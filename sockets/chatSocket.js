const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

const Message = require('../models/Message');
const {
    findConversationForUser,
    hasBlockedParticipant
} = require('../utils/chatAccess');

// Authenticate every socket connection using JWT
function setupChatSocket(io, redisClient) {

    io.use((socket, next) => {
        try {
            const token = socket.handshake.auth.token;

            if (!token) {
                return next(new Error('Authentication token required'));
            }

            const decoded = jwt.verify(token, process.env.JWT_SECRET);

            socket.userId = decoded.id;
            next();

        } catch (error) {
            next(new Error('Invalid or expired token'));
        }
    });

    io.on('connection', (socket) => {

        console.log('User connected:', socket.userId);
        socket.join(`user:${socket.userId}`);

        // Add user to online presence
const userSocketsKey = `presence:user:${socket.userId}`;

(async () => {
    try {
        await redisClient.sadd(userSocketsKey, socket.id);

        const isFirstConnection = await redisClient.sadd(
            'online-users',
            String(socket.userId)
        );

        // Send current online users to this connected client
        const onlineUsers = await redisClient.smembers('online-users');

        socket.emit('online-users', onlineUsers);

        // Notify other users when this user comes online
        if (isFirstConnection === 1) {
            socket.broadcast.emit('user-online', {
                userId: String(socket.userId)
            });
        }

        console.log('User is online:', socket.userId);

    } catch (error) {
        console.error('Presence connection error:', error.message);
    }
})();

        // Join a conversation after checking membership
        socket.on('join-conversation', async (conversationId, callback) => {
            try {
                if (!mongoose.Types.ObjectId.isValid(conversationId)) {
                    return callback?.({ error: 'Invalid conversation ID' });
                }

                const conversation = await findConversationForUser(
                    conversationId,
                    socket.userId
                );

                if (!conversation) {
                    return callback?.({ error: 'Conversation not found or access denied' });
                }

                socket.join(`conversation:${conversationId}`);
                console.log('User joined conversation:', socket.userId, conversationId);

                callback?.({ message: 'Joined conversation successfully' });

            } catch (error) {
                callback?.({ error: 'Unable to join conversation' });
            }
        });

        // Send and save a message
        socket.on('send-message', async (data, callback) => {
            try {
                const { conversationId, text, replyToId } = data || {};

                if (
                    !mongoose.Types.ObjectId.isValid(conversationId) ||
                    typeof text !== 'string' ||
                    !text.trim() ||
                    text.trim().length > 2000
                ) {
                    return callback?.({ error: 'Invalid message data' });
                }

                const conversation = await findConversationForUser(
                    conversationId,
                    socket.userId
                );

                if (!conversation) {
                    return callback?.({ error: 'Conversation not found or access denied' });
                }
                if (await hasBlockedParticipant(conversation)) {
                    return callback?.({ error: 'This conversation is blocked' });
                }
                if (!socket.rooms.has(`conversation:${conversationId}`)) {
                    return callback?.({ error: 'Join the conversation before sending messages' });
                }

                let replyTo = null;
                if (replyToId) {
                    if (!mongoose.Types.ObjectId.isValid(replyToId)) {
                        return callback?.({ error: 'Invalid reply target' });
                    }
                    replyTo = await Message.findOne({
                        _id: replyToId,
                        conversation: conversationId,
                        hiddenFor: { $ne: socket.userId },
                        deletedForEveryone: false
                    }).select('_id');
                    if (!replyTo) {
                        return callback?.({ error: 'Reply target not found in this conversation' });
                    }
                }

                const message = await Message.create({
                    conversation: conversationId,
                    sender: socket.userId,
                    text: text.trim(),
                    replyTo: replyTo?._id || null
                });

                const hydratedMessage = await Message.findById(message._id)
                    .populate('replyTo', '_id sender text createdAt deletedForEveryone');
                const messageData = {
                    ...hydratedMessage.toObject(),
                    _id: message._id,
                    conversation: message.conversation,
                    conversationId: String(message.conversation),
                    sender: message.sender,
                    text: message.text,
                    readBy: message.readBy || [],
                    createdAt: message.createdAt
                };
                
                io.to(`conversation:${conversationId}`).emit(
                    'new-message',
                    messageData
                );
                conversation.participants
                    .filter((participantId) =>
                        String(participantId) !== String(socket.userId)
                    )
                    .forEach((participantId) => {
                        io.to(`user:${participantId}`).emit('new-message-notification', {
                            conversationId: String(conversationId),
                            senderId: String(socket.userId),
                            text: message.text
                        });
                    });

                callback?.({ message: 'Message sent successfully' });

            } catch (error) {
                callback?.({ error: 'Unable to send message' });
            }
        });

        // Typing indicator
socket.on('typing-start', (conversationId) => {
    console.log('Typing started:', socket.userId, conversationId);

    if (!mongoose.Types.ObjectId.isValid(conversationId)) {
        return;
    }

    const room = `conversation:${conversationId}`;

    if (!socket.rooms.has(room)) {
        console.log('User has not joined this room');
        return;
    }

    (async () => {
        const conversation = await findConversationForUser(conversationId, socket.userId);
        if (conversation && !(await hasBlockedParticipant(conversation))) {
            socket.to(room).emit('user-typing', {
                userId: socket.userId,
                conversationId
            });
        }
    })().catch((error) => console.error('Typing authorization error:', error.message));
});

// Stop typing indicator
socket.on('typing-stop', (conversationId) => {
    if (!mongoose.Types.ObjectId.isValid(conversationId)) {
        return;
    }

    const room = `conversation:${conversationId}`;

    if (!socket.rooms.has(room)) {
        return;
    }

    socket.to(room).emit('user-stopped-typing', {
        userId: socket.userId,
        conversationId
    });
});

    // Mark messages as read
socket.on('mark-read', async (conversationId, callback) => {
    try {
        // Validate conversation ID
        if (!mongoose.Types.ObjectId.isValid(conversationId)) {
            return callback?.({ error: 'Invalid conversation ID' });
        }

        // Check whether user is a participant
        const conversation = await findConversationForUser(
            conversationId,
            socket.userId
        );

        if (!conversation) {
            return callback?.({
                error: 'Conversation not found or access denied'
            });
        }

        // Check whether user has joined this conversation
        const room = `conversation:${conversationId}`;

        if (!socket.rooms.has(room)) {
            return callback?.({
                error: 'Please join the conversation first'
            });
        }

        // Mark received messages as read
        const result = await Message.updateMany(
            {
                conversation: conversationId,
                sender: { $ne: socket.userId },
                readBy: { $ne: socket.userId }
            },
            {
                $addToSet: { readBy: socket.userId }
            }
        );

        // Notify the other user
        socket.to(room).emit('messages-read', {
            conversationId,
            userId: String(socket.userId)
        });

        callback?.({
            message: 'Messages marked as read',
            modifiedCount: result.modifiedCount
        });

    } catch (error) {
        console.error('Mark read error:', error.message);
        callback?.({ error: 'Unable to mark messages as read' });
    }
});

        socket.on('disconnect', async () => {
    try {
        const userSocketsKey = `presence:user:${socket.userId}`;

        await redisClient.srem(userSocketsKey, socket.id);

        const remainingSockets = await redisClient.scard(userSocketsKey);

        // Mark offline only when all tabs are disconnected
        if (remainingSockets === 0) {
            await redisClient.del(userSocketsKey);
            await redisClient.srem(
                'online-users',
                String(socket.userId)
            );

            socket.broadcast.emit('user-offline', {
                userId: String(socket.userId)
            });

            console.log('User is offline:', socket.userId);
        }

    } catch (error) {
        console.error('Presence disconnect error:', error.message);
    }
});
    });
}

module.exports = setupChatSocket;
