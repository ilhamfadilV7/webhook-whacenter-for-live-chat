const express = require('express');
const fs = require('fs');
const http = require('http');
const path = require('path');
const morgan = require('morgan');
require('dotenv').config();
const axios = require('axios');
const { Server } = require('socket.io');
const { v4: uuidv4 } = require('uuid');
const db = require('./src/config/database');
const app = express();
const server = http.createServer(app);
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(morgan('dev'));
app.use((req, res, next) => {
    console.log('INCOMING:', req.method, req.originalUrl);
    next();
});


const PORT = process.env.PORT || 3030;
const io = new Server(server, {
    cors: {
        origin: '*',
    }
});

app.set('io', io);

io.on('connection', (socket) => {
    console.log('Dashboard connected:', socket.id);

    socket.on('disconnect', () => {
        console.log('Dashboard disconnected:', socket.id);
    });
});

server.listen(3030, '0.0.0.0', () => {
    console.log('Server running on 0.0.0.0 port 3030');
});





async function sendWaMessage(number, message) {
    const url = 'https://app.whacenter.com/api/send';

    const payload = {
        device_id: process.env.WHACENTER_DEVICE_ID,
        number,
        message 
    };

    const response = await axios.post(url, payload, {
        headers: {
            'Content-Type': 'application/json'
        }
    });

    return response.data;
}


 

app.post('/api/chats/:conversation_id/reply', async (req, res) => {
    const { conversation_id } = req.params;
    const { message } = req.body;

    if (!message) {
        return res.status(400).json({ status: 'message required' });
    }

    try {
        const convoRes = await db.query(
            `SELECT * FROM conversations WHERE id = $1`,
            [conversation_id]
        );

        if (convoRes.rowCount === 0) {
            return res.status(404).json({ status: 'conversation not found' });
        }

        const conversation = convoRes.rows[0];

       
    await sendWaMessage(
    conversation.wa_number,
    message
);

       
        await db.query(
            `INSERT INTO messages
             (id, conversation_id, direction, wa_number, message, message_type)
             VALUES ($1, $2, 'outgoing', $3, $4, 'text')`,
            [
                uuidv4(),
                conversation.id,
                conversation.wa_number,
                message
            ]
        );

       
        await db.query(
            `UPDATE conversations
             SET last_message = $1,
                 last_message_at = NOW()
             WHERE id = $2`,
            [message, conversation.id]
        );

        return res.json({ status: 'sent' });
    } catch (err) {
        console.error(err);
        return res.status(500).json({ status: 'error' });
    }
});


function extractSenderName(payload) {
    return (
        payload.pushName ||
        payload.sender_name ||
        payload.contact_name ||
        null
    );
}

async function getOrCreateConversation(waNumber, deviceId, payload) {
    const senderName = extractSenderName(payload);

    const find = await db.query(
        'SELECT * FROM conversations WHERE wa_number = $1',
        [waNumber]
    );

    if (find.rowCount > 0) {
        const conversation = find.rows[0];

        
        const shouldUpdateName =
            senderName &&
            (
                !conversation.sender_name ||
                conversation.sender_name === conversation.wa_number
            );

        if (shouldUpdateName) {
            await db.query(
                `UPDATE conversations
                 SET sender_name = $1
                 WHERE id = $2`,
                [senderName, conversation.id]
            );

            conversation.sender_name = senderName;
        }

        return conversation;
    }

    const insert = await db.query(
        `INSERT INTO conversations
         (id, wa_number, sender_name, device_id, status)
         VALUES ($1, $2, $3, $4, 'open')
         RETURNING *`,
        [
            uuidv4(),
            waNumber,
            senderName || waNumber,
            deviceId
        ]
    );

    return insert.rows[0];
}

async function saveIncomingMessage(data) {
    await db.query(`
        INSERT INTO messages 
        (id, conversation_id, direction, wa_number, type, message, media_url, raw_payload)
        VALUES ($1,$2,'incoming',$3,$4,$5,$6,$7)
    `, [
        uuidv4(),              
        data.conversation_id,   
        data.wa_number,         
        data.type,              
        data.text,              
        data.media_url,         
        JSON.stringify(data.raw) 
    ]);
}

app.post('/api/whacenter/webhook', async (req, res) => {
    const { from, message, media, device_id } = req.body;

    let msgType = "text";
    let content = message;
    let mediaUrl = null;

    if (media) {
        msgType = "image";
        mediaUrl = media;
    }

    // validasi
    if (!from || (!message && !media)) {
        return res.status(400).json({ status: 'invalid payload' });
    }

    try {
        const conversation = await getOrCreateConversation(
            from,
            device_id,
            req.body
        );

        await saveIncomingMessage({
            conversation_id: conversation.id,
            wa_number: from,
            type: msgType,
            text: content,
            media_url: mediaUrl,
            raw: req.body
        });

        
        const lastMessagePreview =
            msgType === "image" ? "[IMAGE]" : content;

        await db.query(
            `UPDATE conversations
             SET last_message = $1, last_message_at = NOW()
             WHERE id = $2`,
            [lastMessagePreview, conversation.id]
        );

        const io = req.app.get('io');
        io.emit('chat:new', {
            conversation_id: conversation.id,
            wa_number: conversation.wa_number,
            sender_name: conversation.sender_name,
            type: msgType,
            message: content,
            media_url: mediaUrl,
            direction: 'incoming',
            created_at: new Date()
        });

        return res.json({ status: 'ok' });
    } catch (err) {
        console.error(err);
        return res.status(500).json({ status: 'error' });
    }
});



app.get('/api/chats', async (req, res) => {
    const {
        status = 'open',
        search = '',
        limit = 20,
        offset = 0
    } = req.query;

    try {
        const result = await db.query(
            `
            SELECT
                id,
                wa_number,
                sender_name,
                last_message,
                last_message_at,
                status
            FROM conversations
            WHERE status = $1
              AND (
                  sender_name ILIKE $2
                  OR wa_number ILIKE $2
              )
            ORDER BY last_message_at DESC NULLS LAST
            LIMIT $3 OFFSET $4
            `,
            [
                status,
                `%${search}%`,
                limit,
                offset
            ]
        );

        return res.json(result.rows);
    } catch (err) {
        console.error(err);
        return res.status(500).json({ status: 'error' });
    }
});


app.get('/api/chats/:conversation_id', async (req, res) => {
    const { conversation_id } = req.params;

    try {
        const result = await db.query(
            `
            SELECT
                id,
                wa_number,
                sender_name,
                status,
                created_at
            FROM conversations
            WHERE id = $1
            `,
            [conversation_id]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({ status: 'not found' });
        }

        return res.json(result.rows[0]);
    } catch (err) {
        console.error(err);
        return res.status(500).json({ status: 'error' });
    }
});



app.get('/api/chats/:conversation_id/messages', async (req, res) => {
    const { conversation_id } = req.params;
    const { limit = 50, offset = 0 } = req.query;

    try {
        const result = await db.query(
            `
            SELECT
                id,
                direction,
                type,
                message,
                media_url,
                created_at
            FROM messages
            WHERE conversation_id = $1
            ORDER BY created_at ASC
            LIMIT $2 OFFSET $3
            `,
            [conversation_id, limit, offset]
        );

        return res.json(result.rows);
    } catch (err) {
        console.error(err);
        return res.status(500).json({ status: 'error' });
    }
});


app.delete('/api/chats/:conversation_id', async (req, res) => {
    const { conversation_id } = req.params;

    try {
        const result = await db.query(
            `UPDATE conversations
             SET status = 'archived'
             WHERE id = $1`,
            [conversation_id]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({ status: 'not found' });
        }


        const io = req.app.get('io');
        io.emit('chat:deleted', {
            conversation_id
        });

        return res.json({ status: 'pesan berhasil dipindahkan ke archived' });
    } catch (err) {
        console.error(err);
        return res.status(500).json({ status: 'error' });
    }
});


