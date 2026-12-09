const express = require('express');
const mongoose = require('mongoose');

const auth = require('../middleware/auth');
const Conversation = require('../models/Conversation');
const Report = require('../models/Report');
const User = require('../models/User');
const { findConversationForUser } = require('../utils/chatAccess');

const router = express.Router();

router.get('/blocked', auth, async (req, res) => {
    try {
        const user = await User.findById(req.user.id).select('blockedUsers');
        if (!user) return res.status(404).json({ message: 'User not found' });
        return res.json(user.blockedUsers.map(String));
    } catch (error) {
        console.error('Fetch blocked contacts error:', error.message);
        return res.status(500).json({ message: 'Unable to fetch blocked contacts' });
    }
});

router.get('/blocking-me', auth, async (req, res) => {
    try {
        const users = await User.find({ blockedUsers: req.user.id }).select('_id');
        return res.json(users.map((user) => String(user._id)));
    } catch (error) {
        console.error('Fetch block status error:', error.message);
        return res.status(500).json({ message: 'Unable to fetch block status' });
    }
});

async function updateBlockState(req, res, blocked) {
    try {
        const contactId = req.params.id;
        if (
            !mongoose.Types.ObjectId.isValid(contactId) ||
            String(contactId) === String(req.user.id)
        ) {
            return res.status(400).json({ message: 'Invalid contact ID' });
        }

        const contact = await User.findById(contactId).select('_id');
        if (!contact) return res.status(404).json({ message: 'Contact not found' });

        const update = blocked
            ? { $addToSet: { blockedUsers: contactId } }
            : { $pull: { blockedUsers: contactId } };
        await User.updateOne({ _id: req.user.id }, update);

        const payload = {
            conversationId: null,
            userId: String(req.user.id),
            contactId: String(contactId),
            blocked
        };
        const conversation = await Conversation.findOne({
            participants: { $all: [req.user.id, contactId], $size: 2 }
        });
        if (conversation) {
            payload.conversationId = String(conversation._id);
        }
        req.app.get('io')?.to(`user:${req.user.id}`).emit('contact-block-state', payload);
        req.app.get('io')?.to(`user:${contactId}`).emit('contact-block-state', payload);

        return res.json({ contactId: String(contactId), blocked });
    } catch (error) {
        console.error('Update contact block error:', error.message);
        return res.status(500).json({ message: 'Unable to update contact block' });
    }
}

router.post('/:id/block', auth, (req, res) => updateBlockState(req, res, true));
router.delete('/:id/block', auth, (req, res) => updateBlockState(req, res, false));

router.post('/:id/report', auth, async (req, res) => {
    try {
        const { conversationId, reason } = req.body || {};
        if (
            !mongoose.Types.ObjectId.isValid(req.params.id) ||
            String(req.params.id) === String(req.user.id)
        ) {
            return res.status(400).json({ message: 'Invalid contact ID' });
        }
        if (
            !mongoose.Types.ObjectId.isValid(conversationId) ||
            typeof reason !== 'string' ||
            reason.trim().length < 5 ||
            reason.trim().length > 500
        ) {
            return res.status(400).json({ message: 'Provide a report reason between 5 and 500 characters' });
        }

        const conversation = await findConversationForUser(
            conversationId,
            req.user.id
        );
        if (
            !conversation ||
            !conversation.participants.some(
                (participant) => String(participant) === String(req.params.id)
            )
        ) {
            return res.status(404).json({ message: 'Conversation or contact not found' });
        }

        const contactExists = await User.exists({ _id: req.params.id });
        if (!contactExists) return res.status(404).json({ message: 'Contact not found' });

        const report = await Report.create({
            reporter: req.user.id,
            reportedUser: req.params.id,
            conversation: conversation._id,
            reason: reason.trim()
        });
        return res.status(201).json({
            id: report._id,
            status: report.status,
            message: 'Report submitted for review'
        });
    } catch (error) {
        console.error('Report contact error:', error.message);
        return res.status(500).json({ message: 'Unable to submit report' });
    }
});

module.exports = router;
