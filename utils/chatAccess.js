const mongoose = require('mongoose');

const Conversation = require('../models/Conversation');
const User = require('../models/User');

async function findConversationForUser(conversationId, userId) {
    if (!mongoose.Types.ObjectId.isValid(conversationId)) {
        return null;
    }

    return Conversation.findOne({
        _id: conversationId,
        participants: userId
    });
}

async function hasBlockedUsers(participantIds) {
    return Boolean(
        await User.exists({
            _id: { $in: participantIds },
            blockedUsers: { $in: participantIds }
        })
    );
}

async function hasBlockedParticipant(conversation) {
    const participantIds = conversation.participants.map((participant) =>
        String(participant._id || participant)
    );

    return hasBlockedUsers(participantIds);
}

module.exports = {
    findConversationForUser,
    hasBlockedParticipant,
    hasBlockedUsers
};
