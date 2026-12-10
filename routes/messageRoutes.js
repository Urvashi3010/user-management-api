
const express = require('express');
const mongoose = require('mongoose');

const Message = require('../models/Message');
const Conversation = require('../models/Conversation');
const auth = require('../middleware/auth');
const {
    findConversationForUser,
    hasBlockedParticipant
} = require('../utils/chatAccess');

const router = express.Router();

const getRoom = (conversationId) => `conversation:${conversationId}`;
const getUserRoom = (userId) => `user:${userId}`;

function emitMessage(req, conversationId, event, message) {
    const data = message.toObject ? message.toObject() : message;
    data.conversationId = String(conversationId);
    req.app.get('io')?.to(getRoom(conversationId)).emit(event, data);
}

async function getVisibleMessage(messageId, userId) {
    if (!mongoose.Types.ObjectId.isValid(messageId)) return null;

    return Message.findOne({
        _id: messageId,
        hiddenFor: { $ne: userId }
    });
}

router.post('/forward', auth, async (req, res) => {
    try {
        const { messageId, conversationId } = req.body || {};
        const source = await getVisibleMessage(messageId, req.user.id);
        const targetConversation = await findConversationForUser(
            conversationId,
            req.user.id
        );

        if (!source || source.deletedForEveryone || !targetConversation) {
            return res.status(404).json({ message: 'Message or conversation not found' });
        }

        const sourceConversation = await findConversationForUser(
            source.conversation,
            req.user.id
        );
        if (!sourceConversation) {
            return res.status(404).json({ message: 'Message not found' });
        }
        if (await hasBlockedParticipant(targetConversation)) {
            return res.status(403).json({ message: 'This conversation is blocked' });
        }

        const forwarded = await Message.create({
            conversation: targetConversation._id,
            sender: req.user.id,
            text: source.text,
            forwardedFrom: source._id
        });

        emitMessage(req, targetConversation._id, 'new-message', forwarded);
        const io = req.app.get('io');
        targetConversation.participants
            .filter((participantId) => String(participantId) !== String(req.user.id))
            .forEach((participantId) => {
                io?.to(`user:${participantId}`).emit('new-message-notification', {
                    conversationId: String(targetConversation._id),
                    senderId: String(req.user.id),
                    text: forwarded.text
                });
            });
        return res.status(201).json(forwarded);
    } catch (error) {
        console.error('Forward message error:', error.message);
        return res.status(500).json({ message: 'Unable to forward message' });
    }
});

router.get('/:conversationId/pinned', auth, async (req, res) => {
    try {
        const conversation = await findConversationForUser(
            req.params.conversationId,
            req.user.id
        );
        if (!conversation) {
            return res.status(404).json({ message: 'Conversation not found or access denied' });
        }

        const messages = await Message.find({
            conversation: conversation._id,
            pinned: true,
            hiddenFor: { $ne: req.user.id }
        })
            .populate('replyTo', '_id sender text createdAt deletedForEveryone')
            .sort({ createdAt: -1 })
            .limit(100);

        return res.json(messages);
    } catch (error) {
        console.error('Fetch pinned messages error:', error.message);
        return res.status(500).json({ message: 'Unable to fetch pinned messages' });
    }
});

router.post('/:conversationId/clear', auth, async (req, res) => {
    try {
        const conversation = await findConversationForUser(
            req.params.conversationId,
            req.user.id
        );
        if (!conversation) {
            return res.status(404).json({ message: 'Conversation not found or access denied' });
        }

        await Message.updateMany(
            { conversation: conversation._id, hiddenFor: { $ne: req.user.id } },
            { $addToSet: { hiddenFor: req.user.id } }
        );

        req.app.get('io')?.to(getUserRoom(req.user.id)).emit('conversation-cleared', {
            conversationId: String(conversation._id)
        });
        return res.json({ message: 'Conversation cleared for this account' });
    } catch (error) {
        console.error('Clear conversation error:', error.message);
        return res.status(500).json({ message: 'Unable to clear conversation' });
    }
});

router.patch('/:messageId', auth, async (req, res) => {
    try {
        const { text } = req.body || {};
        if (typeof text !== 'string' || !text.trim() || text.trim().length > 2000) {
            return res.status(400).json({ message: 'Message must contain 1 to 2000 characters' });
        }

        const message = await getVisibleMessage(req.params.messageId, req.user.id);
        if (!message) return res.status(404).json({ message: 'Message not found' });

        const conversation = await findConversationForUser(
            message.conversation,
            req.user.id
        );
        if (!conversation) {
            return res.status(404).json({ message: 'Message not found' });
        }
        if (String(message.sender) !== String(req.user.id)) {
            return res.status(403).json({ message: 'You can only edit your own messages' });
        }
        if (message.deletedForEveryone) {
            return res.status(409).json({ message: 'Deleted messages cannot be edited' });
        }
        if (await hasBlockedParticipant(conversation)) {
            return res.status(403).json({ message: 'This conversation is blocked' });
        }

        message.text = text.trim();
        message.editedAt = new Date();
        await message.save();
        emitMessage(req, conversation._id, 'message-updated', message);
        return res.json(message);
    } catch (error) {
        console.error('Edit message error:', error.message);
        return res.status(500).json({ message: 'Unable to edit message' });
    }
});

router.post('/:messageId/delete-for-me', auth, async (req, res) => {
    try {
        const message = await getVisibleMessage(req.params.messageId, req.user.id);
        if (!message) return res.status(404).json({ message: 'Message not found' });

        const conversation = await findConversationForUser(
            message.conversation,
            req.user.id
        );
        if (!conversation) {
            return res.status(404).json({ message: 'Message not found' });
        }

        await Message.updateOne(
            { _id: message._id },
            { $addToSet: { hiddenFor: req.user.id } }
        );
        req.app.get('io')?.to(getUserRoom(req.user.id)).emit('message-hidden', {
            conversationId: String(conversation._id),
            messageId: String(message._id)
        });
        return res.json({ message: 'Message deleted for you' });
    } catch (error) {
        console.error('Delete message for me error:', error.message);
        return res.status(500).json({ message: 'Unable to delete message' });
    }
});

router.post('/:messageId/delete-for-everyone', auth, async (req, res) => {
    try {
        const message = await getVisibleMessage(req.params.messageId, req.user.id);
        if (!message) return res.status(404).json({ message: 'Message not found' });

        const conversation = await findConversationForUser(
            message.conversation,
            req.user.id
        );
        if (!conversation) {
            return res.status(404).json({ message: 'Message not found' });
        }
        if (String(message.sender) !== String(req.user.id)) {
            return res.status(403).json({ message: 'You can only delete your own messages for everyone' });
        }
        if (message.deletedForEveryone) {
            return res.json({ message: 'Message was already deleted' });
        }
        if (await hasBlockedParticipant(conversation)) {
            return res.status(403).json({ message: 'This conversation is blocked' });
        }

        message.text = 'Message deleted';
        message.deletedForEveryone = true;
        message.deletedAt = new Date();
        message.replyTo = null;
        message.reactions = [];
        message.pinned = false;
        message.pinnedBy = [];
        await message.save();

        emitMessage(req, conversation._id, 'message-deleted-everyone', message);
        return res.json(message);
    } catch (error) {
        console.error('Delete message for everyone error:', error.message);
        return res.status(500).json({ message: 'Unable to delete message for everyone' });
    }
});

router.post('/:messageId/pin', auth, async (req, res) => {
    try {
        const { pinned } = req.body || {};
        if (typeof pinned !== 'boolean') {
            return res.status(400).json({ message: 'Pinned must be true or false' });
        }

        const message = await getVisibleMessage(req.params.messageId, req.user.id);
        if (!message || message.deletedForEveryone) {
            return res.status(404).json({ message: 'Message not found' });
        }
        const conversation = await findConversationForUser(
            message.conversation,
            req.user.id
        );
        if (!conversation) {
            return res.status(404).json({ message: 'Message not found' });
        }
        if (await hasBlockedParticipant(conversation)) {
            return res.status(403).json({ message: 'This conversation is blocked' });
        }

        message.pinned = pinned;
        message.pinnedBy = pinned ? [req.user.id] : [];
        await message.save();
        emitMessage(req, conversation._id, 'message-pin-updated', message);
        return res.json(message);
    } catch (error) {
        console.error('Pin message error:', error.message);
        return res.status(500).json({ message: 'Unable to update pinned message' });
    }
});

router.put('/:messageId/reactions', auth, async (req, res) => {
    try {
        const requestEmoji = req.body?.emoji;
        const emoji = typeof requestEmoji === 'string'
            ? requestEmoji.trim()
            : requestEmoji;
        if (
            emoji !== null &&
            emoji !== '' &&
            (typeof emoji !== 'string' || Array.from(emoji).length > 8)
        ) {
            return res.status(400).json({ message: 'Reaction must be a single emoji or empty' });
        }

        const message = await getVisibleMessage(req.params.messageId, req.user.id);
        if (!message || message.deletedForEveryone) {
            return res.status(404).json({ message: 'Message not found' });
        }
        const conversation = await findConversationForUser(
            message.conversation,
            req.user.id
        );
        if (!conversation) {
            return res.status(404).json({ message: 'Message not found' });
        }
        if (await hasBlockedParticipant(conversation)) {
            return res.status(403).json({ message: 'This conversation is blocked' });
        }

        const existingReaction = message.reactions.find(
            (reaction) => String(reaction.user) === String(req.user.id)
        );
        if (emoji === null || emoji === '') {
            if (existingReaction) message.reactions.pull({ user: req.user.id });
        } else if (existingReaction) {
            existingReaction.emoji = emoji;
        } else {
            message.reactions.push({ user: req.user.id, emoji });
        }

        await message.save();
        emitMessage(req, conversation._id, 'message-reaction-updated', message);
        return res.json(message);
    } catch (error) {
        console.error('Update message reaction error:', error.message);
        return res.status(500).json({ message: 'Unable to update reaction' });
    }
});

router.get('/:conversationId/export', auth, async (req, res) => {
    try {
        const conversation = await findConversationForUser(
            req.params.conversationId,
            req.user.id
        );
        if (!conversation) {
            return res.status(404).json({ message: 'Conversation not found or access denied' });
        }

        const messages = await Message.find({
            conversation: conversation._id,
            hiddenFor: { $ne: req.user.id }
        })
            .populate('sender', 'name email')
            .sort({ createdAt: 1 })
            .lean();

        const contents = messages.map((message) => {
            const timestamp = new Date(message.createdAt).toLocaleString();
            const sender = message.sender?.name || message.sender?.email || 'Unknown';
            const text = message.deletedForEveryone ? 'Message deleted' : message.text;
            const edited = message.editedAt ? ' (edited)' : '';
            return `[${timestamp}] ${sender}: ${text}${edited}`;
        });

        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader(
            'Content-Disposition',
            `attachment; filename="chat-${conversation._id}.txt"`
        );
        return res.send(contents.join('\n'));
    } catch (error) {
        console.error('Export conversation error:', error.message);
        return res.status(500).json({ message: 'Unable to export conversation' });
    }
});

// Get messages of a conversation
router.get('/:conversationId', auth, async (req, res) => {
    try {
        const { conversationId } = req.params;

        if (!mongoose.Types.ObjectId.isValid(conversationId)) {
            return res.status(400).json({
                message: 'Invalid conversation ID'
            });
        }

        const conversation = await Conversation.findOne({
            _id: conversationId,
            participants: req.user.id
        });

        if (!conversation) {
            return res.status(404).json({
                message: 'Conversation not found or access denied'
            });
        }

        const messages = await Message.find({
            conversation: conversationId,
            hiddenFor: { $ne: req.user.id }
        })
        .populate('replyTo', '_id sender text createdAt deletedForEveryone')
        .sort({ createdAt: 1 })
        .limit(100);

        res.json(messages);

    } catch (error) {
        res.status(500).json({
            message: 'Unable to fetch messages'
        });
    }
});

module.exports = router;
