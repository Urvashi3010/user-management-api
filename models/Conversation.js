
const mongoose = require('mongoose');

const participantSettingsSchema = new mongoose.Schema(
    {
        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            required: true
        },
        muted: {
            type: Boolean,
            default: false
        },
        archived: {
            type: Boolean,
            default: false
        }
    },
    { _id: false }
);

const conversationSchema = new mongoose.Schema(
    {
        participants: [
            {
                type: mongoose.Schema.Types.ObjectId,
                ref: 'User',
                required: true
            }
        ],
        participantSettings: {
            type: [participantSettingsSchema],
            default: []
        }
    },
    {
        timestamps: true
    }
);

module.exports = mongoose.model('Conversation', conversationSchema);
