
const express = require('express');
const mongoose = require('mongoose');

const Conversation = require('../models/Conversation');
const User = require('../models/User');
const auth = require('../middleware/auth');
const {
    findConversationForUser,
    hasBlockedParticipant,
    hasBlockedUsers
} = require('../utils/chatAccess');

const router = express.Router();

function addViewerSettings(conversation, userId) {
    const data = conversation.toObject();
    const settings = data.participantSettings || [];
    data.viewerSettings = settings.find(
        (setting) => String(setting.user) === String(userId)
    ) || { muted: false, archived: false };
    delete data.participantSettings;
    return data;
}

// Create or get a conversation
router.post('/', auth, async (req, res) => {
    try {
        const { userId } = req.body || {};

        if (!mongoose.Types.ObjectId.isValid(userId)) {
            return res.status(400).json({ message: 'Invalid user ID' });
        }

        if (String(userId) === String(req.user.id)) {
            return res.status(400).json({ message: 'Cannot chat with yourself' });
        }
        if (!(await User.exists({ _id: userId }))) {
            return res.status(404).json({ message: 'User not found' });
        }

        const participants = [req.user.id, userId];
        let conversation = await Conversation.findOne({
            participants: { $all: participants, $size: 2 }
        });

        if (!conversation) {
            if (await hasBlockedUsers(participants)) {
                return res.status(403).json({ message: 'This contact is blocked' });
            }
            conversation = await Conversation.create({
                participants
            });
        }

        res.status(200).json(addViewerSettings(conversation, req.user.id));

    } catch (error) {
        res.status(500).json({ message: 'Server error' });
    }
});

// Get logged-in user's conversations
router.get('/', auth, async (req, res) => {
    try {
        const conversations = await Conversation.find({
            participants: req.user.id
        })
            .populate('participants', 'name email')
            .sort({ updatedAt: -1 });

        res.status(200).json(
            conversations.map((conversation) =>
                addViewerSettings(conversation, req.user.id)
            )
        );

    } catch (error) {
        res.status(500).json({ message: 'Server error' });
    }
});

router.patch('/:conversationId/settings', auth, async (req, res) => {
    try {
        const updates = req.body || {};
        const allowedKeys = ['muted', 'archived'];
        const keys = Object.keys(updates);

        if (
            keys.length === 0 ||
            keys.some((key) => !allowedKeys.includes(key)) ||
            keys.some((key) => typeof updates[key] !== 'boolean')
        ) {
            return res.status(400).json({ message: 'Provide muted or archived as a boolean' });
        }

        const conversation = await findConversationForUser(
            req.params.conversationId,
            req.user.id
        );
        if (!conversation) {
            return res.status(404).json({ message: 'Conversation not found or access denied' });
        }

        let settings = conversation.participantSettings.find(
            (item) => String(item.user) === String(req.user.id)
        );
        if (!settings) {
            conversation.participantSettings.push({ user: req.user.id });
            settings = conversation.participantSettings[
                conversation.participantSettings.length - 1
            ];
        }

        for (const key of keys) settings[key] = updates[key];
        await conversation.save();

        const viewerSettings = {
            muted: settings.muted,
            archived: settings.archived
        };
        req.app.get('io')?.to(`user:${req.user.id}`).emit(
            'conversation-settings-updated',
            {
                conversationId: String(conversation._id),
                settings: viewerSettings
            }
        );
        return res.json({
            conversationId: String(conversation._id),
            viewerSettings
        });
    } catch (error) {
        console.error('Update conversation settings error:', error.message);
        return res.status(500).json({ message: 'Unable to update conversation settings' });
    }
});

module.exports = router;
