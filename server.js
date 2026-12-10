const Redis = require('ioredis');
const { createAdapter } = require('@socket.io/redis-adapter');
const http = require('http');
const { Server } = require('socket.io');
const setupChatSocket = require('./sockets/chatSocket');
const conversationRoutes = require('./routes/conversationRoutes');
const messageRoutes = require('./routes/messageRoutes');
const userActionRoutes = require('./routes/userActionRoutes');

require('dotenv').config();
const mongoose = require('mongoose');
const bcrypt = require('bcrypt');
const User = require('./models/User');
const jwt = require('jsonwebtoken');
const auth = require('./middleware/auth');

const express = require('express');

const app = express();

const pubClient = new Redis(
    process.env.REDIS_URL || 'redis://127.0.0.1:6379'
);
const subClient = pubClient.duplicate();

pubClient.on('error', (err) => {
    console.error('Redis Pub Client Error:', err.message);
});

subClient.on('error', (err) => {
    console.error('Redis Sub Client Error:', err.message);
});

// Allow browser requests during local development
app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') {
        return res.sendStatus(204);
    }

    next();
});

const httpServer = http.createServer(app);

const io = new Server(httpServer, {
    cors: {
        origin: '*',
        methods: ['GET', 'POST']
    }
});

app.set('io', io);

app.use(express.json());

app.use((req, res, next) => {
    console.log("Request received:", req.method, req.url);
    next();
});

app.use('/api/conversations', conversationRoutes);
app.use('/api/messages', messageRoutes);
app.use('/users', userActionRoutes);

app.get('/', (req, res) => {
    res.send("Hello Express");
});


app.get('/users', async (req, res) => {
    try {
        const users = await User.find().select('_id name email createdAt');
        res.json(users);
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

app.get('/users/:id', async (req, res) => {
    try {
        const user = await User.findById(req.params.id).select('_id name email createdAt');
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        res.json(user);
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});
app.post('/users', async (req, res) => {
    try {
        const { name, email, password } = req.body;

        if (!name || !email || !password) {
            return res.status(400).json({
                message: "Name, email and password are required"
            });
        }

        const existingUser = await User.findOne({ email });

        if (existingUser) {
            return res.status(409).json({
                message: "Email already registered"
            });
        }

        const hashedPassword = await bcrypt.hash(password, 10);

        const newUser = new User({
            name,
            email,
            password: hashedPassword
        });

        await newUser.save();

        res.status(201).json({
            message: "User registered successfully",
            user: {
                id: newUser._id,
                name: newUser.name,
                email: newUser.email
            }
        });

    } catch (err) {
        res.status(500).json({
            message: err.message
        });
    }
});

app.post('/login', async (req, res) => {
    try {
        const { email, password } = req.body;

        if (!email || !password) {
            return res.status(400).json({
                message: "Email and password are required"
            });
        }

        const user = await User.findOne({ email });

        if (!user) {
            return res.status(404).json({
                message: "User not found"
            });
        }

        const isPasswordMatch = await bcrypt.compare(
            password,
            user.password
        );

        if (!isPasswordMatch) {
            return res.status(401).json({
                message: "Invalid password"
            });
        }

        const token = jwt.sign(
    {
        id: user._id,
        email: user.email
    },
    process.env.JWT_SECRET,
    {
        expiresIn: '1h'
    }
);

res.json({
    message: "Login successful",
    token: token,
    user: {
        id: user._id,
        name: user.name,
        email: user.email
    }
});

    } catch (err) {
        res.status(500).json({
            message: err.message
        });
    }
});

app.get('/profile', auth, async (req, res) => {
    try {
        const user = await User.findById(req.user.id).select('-password -blockedUsers');

        if (!user) {
            return res.status(404).json({
                message: "User not found"
            });
        }

        res.json({
            message: "Profile fetched successfully",
            user: user
        });

    } catch (err) {
        res.status(500).json({
            message: err.message
        });
    }
});

app.put('/users/:id', auth, async (req, res) => {

    if (req.params.id !== req.user.id) {
    return res.status(403).json({
        message: "You can only update your own account"
    });
}

    try {
        const { name, email } = req.body;

        const updatedUser = await User.findByIdAndUpdate(
            req.params.id,
            {
                name: name,
                email: email
            },
            {
                new: true,
                runValidators: true
            }
        );

        if (!updatedUser) {
            return res.status(404).json({
                message: "User not found"
            });
        }

        const userResponse = updatedUser.toObject();
        delete userResponse.password;
        delete userResponse.blockedUsers;

        res.json(userResponse);

    } catch (err) {
        res.status(500).json({
            message: err.message
        });
    }
});

app.delete('/users/:id', auth, async (req, res) => {

    if (req.params.id !== req.user.id) {
    return res.status(403).json({
        message: "You can only delete your own account"
    });
    }
        try {
        const deletedUser = await User.findByIdAndDelete(req.params.id);

        if (!deletedUser) {
            return res.status(404).json({
                message: "User not found"
            });
        }

        res.json({
            message: "User deleted successfully"
        });

    } catch (err) {
        res.status(500).json({
            message: err.message
        });
    }
});

async function startServer() {
    try {
        await mongoose.connect(process.env.MONGO_URI);
        console.log("MongoDB connected successfully");

        await Promise.all([
            pubClient.ping(),
            subClient.ping()
        ]);

        console.log("Redis connected successfully");

        io.adapter(createAdapter(pubClient, subClient));

        console.log("Redis Socket.IO adapter configured");

        setupChatSocket(io, pubClient);

        httpServer.listen(process.env.PORT || 3000, '0.0.0.0', () => {
            console.log("Server is running at http://127.0.0.1:3000");
        });

    } catch (error) {
        console.log("Server startup error:", error.message);
        process.exit(1);
    }
}

startServer();

