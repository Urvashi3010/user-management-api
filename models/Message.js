
const mongoose = require('mongoose');

const reactionSchema = new mongoose.Schema(
    {
        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            required: true
        },
        emoji: {
            type: String,
            required: true,
            trim: true,
            maxlength: 16
        }
    },
    { _id: false }
);

const messageSchema = new mongoose.Schema(
    {
        conversation: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Conversation',
            required: true
        },

        sender: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            required: true
        },

        text: {
            type: String,
            required: true,
            trim: true,
            maxlength: 2000
        },

        // Store users who have read this message
        readBy: [
            {
                type: mongoose.Schema.Types.ObjectId,
                ref: 'User'
            }
        ],
        replyTo: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Message',
            default: null
        },
        forwardedFrom: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Message',
            default: null
        },
        editedAt: {
            type: Date,
            default: null
        },
        deletedForEveryone: {
            type: Boolean,
            default: false
        },
        deletedAt: {
            type: Date,
            default: null
        },
        hiddenFor: [
            {
                type: mongoose.Schema.Types.ObjectId,
                ref: 'User'
            }
        ],
        pinned: {
            type: Boolean,
            default: false
        },
        pinnedBy: [
            {
                type: mongoose.Schema.Types.ObjectId,
                ref: 'User'
            }
        ],
        reactions: {
            type: [reactionSchema],
            default: []
        }
    },
    {
        timestamps: true
    }
);

module.exports = mongoose.model('Message', messageSchema);
