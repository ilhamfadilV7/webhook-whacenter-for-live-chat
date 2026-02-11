const express = require("express");
const fs = require("fs");
const http = require("http");
const path = require("path");
const morgan = require("morgan");
require("dotenv").config();
const axios = require("axios");
const { Server } = require("socket.io");
const { v4: uuidv4 } = require("uuid");
const db = require("./src/config/database");

const app = express();
const server = http.createServer(app);

app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(morgan("dev"));

// Buat folder untuk menyimpan gambar
const UPLOAD_DIR = path.join(__dirname, "uploads", "whatsapp-media");
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

// Serve static files untuk akses gambar
app.use("/uploads", express.static(path.join(__dirname, "uploads")));

// ========== CACHE SYSTEM ==========
// In-memory cache untuk gambar (backup jika file hilang)
const imageCache = new Map();

// Cleanup cache setiap 10 menit (hapus yang > 30 menit)
setInterval(
  () => {
    const now = Date.now();
    const CACHE_TTL = 30 * 60 * 1000; // 30 menit

    let deletedCount = 0;
    for (const [key, value] of imageCache.entries()) {
      if (now - value.timestamp > CACHE_TTL) {
        imageCache.delete(key);
        deletedCount++;
      }
    }

    if (deletedCount > 0) {
      console.log(`🗑️ Cleaned ${deletedCount} expired cache entries`);
    }
  },
  10 * 60 * 1000,
);

app.use((req, res, next) => {
  console.log("INCOMING:", req.method, req.originalUrl);
  next();
});

const PORT = process.env.PORT || 3030;
const io = new Server(server, {
  cors: {
    origin: "*",
  },
});

app.set("io", io);

io.on("connection", (socket) => {
  console.log("Dashboard connected:", socket.id);
  socket.on("disconnect", () => {
    console.log("Dashboard disconnected:", socket.id);
  });
});

server.listen(3030, "0.0.0.0", () => {
  console.log("Server running on 0.0.0.0 port 3030");
  console.log("📦 Image cache system: ACTIVE");
});

// ========== HELPER FUNCTIONS ==========
async function downloadAndCacheImage(mediaUrl) {
  try {
    console.log("⚡ Downloading from Whacenter:", mediaUrl);
    const startTime = Date.now();

    const response = await axios({
      method: "GET",
      url: mediaUrl,
      responseType: "arraybuffer",
      timeout: 8000,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        Referer: "https://app.whacenter.com/",
        Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
      },
      maxRedirects: 5,
    });

    const downloadTime = Date.now() - startTime;
    const contentType = response.headers["content-type"];

    console.log(`⏱️ Download completed in: ${downloadTime}ms`);
    console.log(`📄 Content-Type: ${contentType}`);

    // Cek apakah gambar valid
    if (!contentType || !contentType.startsWith("image/")) {
      const preview = Buffer.from(response.data).toString("utf8", 0, 100);
      console.error("❌ Not an image! Preview:", preview);
      return null;
    }

    // Tentukan extension
    let fileExtension = ".jpg";
    if (contentType.includes("png")) fileExtension = ".png";
    else if (contentType.includes("gif")) fileExtension = ".gif";
    else if (contentType.includes("webp")) fileExtension = ".webp";

    const fileName = `${uuidv4()}${fileExtension}`;
    const filePath = path.join(UPLOAD_DIR, fileName);
    const imageBuffer = Buffer.from(response.data);

    // Simpan ke file system
    fs.writeFileSync(filePath, imageBuffer);

    const relativePath = `/uploads/whatsapp-media/${fileName}`;
    const fileSize = fs.statSync(filePath).size;

    console.log("✅ Image saved to file:", relativePath);
    console.log("📦 File size:", (fileSize / 1024).toFixed(2), "KB");

    // Cache di memory (backup)
    imageCache.set(fileName, {
      buffer: imageBuffer,
      contentType: contentType,
      timestamp: Date.now(),
    });

    console.log("💾 Image cached in memory");

    return {
      path: relativePath,
      fileName: fileName,
      size: fileSize,
      contentType: contentType,
    };
  } catch (error) {
    console.error("❌ Download error:", error.message);
    if (error.response) {
      console.error("Response status:", error.response.status);
    }
    return null;
  }
}

async function sendWaMessage(number, message) {
  const url = "https://app.whacenter.com/api/send";
  const payload = {
    device_id: process.env.WHACENTER_DEVICE_ID,
    number,
    message,
  };
  const response = await axios.post(url, payload, {
    headers: { "Content-Type": "application/json" },
  });
  return response.data;
}

// ========== API ENDPOINTS ==========

app.post("/api/chats/:conversation_id/reply", async (req, res) => {
  const { conversation_id } = req.params;
  const { message } = req.body;

  if (!message) {
    return res.status(400).json({ status: "message required" });
  }

  try {
    const convoRes = await db.query(
      `SELECT * FROM conversations WHERE id = $1`,
      [conversation_id],
    );

    if (convoRes.rowCount === 0) {
      return res.status(404).json({ status: "conversation not found" });
    }

    const conversation = convoRes.rows[0];
    await sendWaMessage(conversation.wa_number, message);

    await db.query(
      `INSERT INTO messages
       (id, conversation_id, direction, wa_number, message, message_type, type)
       VALUES ($1, $2, 'outgoing', $3, $4, 'text', 'text')`,
      [uuidv4(), conversation.id, conversation.wa_number, message],
    );

    await db.query(
      `UPDATE conversations
       SET last_message = $1, last_message_at = NOW()
       WHERE id = $2`,
      [message, conversation.id],
    );

    return res.json({ status: "sent" });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ status: "error" });
  }
});

function extractSenderName(payload) {
  return (
    payload.pushName || payload.sender_name || payload.contact_name || null
  );
}

async function getOrCreateConversation(waNumber, deviceId, payload) {
  const senderName = extractSenderName(payload);
  const find = await db.query(
    "SELECT * FROM conversations WHERE wa_number = $1",
    [waNumber],
  );

  if (find.rowCount > 0) {
    const conversation = find.rows[0];
    const shouldUpdateName =
      senderName &&
      (!conversation.sender_name ||
        conversation.sender_name === conversation.wa_number);

    if (shouldUpdateName) {
      await db.query(
        `UPDATE conversations SET sender_name = $1 WHERE id = $2`,
        [senderName, conversation.id],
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
    [uuidv4(), waNumber, senderName || waNumber, deviceId],
  );
  return insert.rows[0];
}

async function saveIncomingMessage(data) {
  await db.query(
    `INSERT INTO messages 
     (id, conversation_id, direction, wa_number, type, message_type, message, media_url, raw_payload)
     VALUES ($1, $2, 'incoming', $3, $4, $5, $6, $7, $8)`,
    [
      data.id,
      data.conversation_id,
      data.wa_number,
      data.type,
      data.type,
      data.text,
      data.media_url,
      JSON.stringify(data.raw),
    ],
  );
}

// ========== WEBHOOK HANDLER (WITH CACHE) ==========
app.post("/api/whacenter/webhook", async (req, res) => {
  console.log("=== WEBHOOK PAYLOAD ===");
  console.log(JSON.stringify(req.body, null, 2));
  console.log("======================");

  const { from, message, media, device_id } = req.body;

  let msgType = "text";
  let content = message;
  let localMediaPath = null;

  if (!from || (!message && !media)) {
    return res.status(400).json({ status: "invalid payload" });
  }

  try {
    // ====== BUAT messageId DI AWAL ======
    const messageId = uuidv4();

    // ====== HANDLE MEDIA ======
    if (media) {
      msgType = "image";
      content = null;

      const imageData = await downloadAndCacheImage(media);

      if (imageData) {
        localMediaPath = imageData.path;
      } else {
        console.error("⚠️ Download failed, creating fallback proxy URL");

        const proxyId = uuidv4();
        localMediaPath = `/api/media-proxy/${proxyId}`;

        // Sekarang messageId sudah ada
        imageCache.set(`proxy_${proxyId}`, {
          originalUrl: media,
          timestamp: Date.now(),
          type: "proxy",
          message_id: messageId,
        });

        console.log("📎 Created proxy URL:", localMediaPath);
      }
    }

    // ====== Conversation ======
    const conversation = await getOrCreateConversation(
      from,
      device_id || "unknown",
      req.body,
    );

    // ====== SAVE MESSAGE ======
    await saveIncomingMessage({
      id: messageId,
      conversation_id: conversation.id,
      wa_number: from,
      type: msgType,
      text: content,
      media_url: localMediaPath || null,
      raw: req.body,
    });

    const lastMessagePreview = msgType === "image" ? "📷 [IMAGE]" : content;

    await db.query(
      `UPDATE conversations
       SET last_message = $1, last_message_at = NOW()
       WHERE id = $2`,
      [lastMessagePreview, conversation.id],
    );

    const io = req.app.get("io");
    io.emit("chat:new", {
      conversation_id: conversation.id,
      wa_number: conversation.wa_number,
      sender_name: conversation.sender_name,
      type: msgType,
      message: content,
      media_url: localMediaPath,
      direction: "incoming",
      created_at: new Date(),
    });

    return res.json({ status: "ok" });
  } catch (err) {
    console.error("❌ Webhook error:", err);
    return res.status(500).json({ status: "error" });
  }
});

// ========== MEDIA PROXY ENDPOINT (untuk serve dari cache) ==========
app.get("/api/media-proxy/:id", async (req, res) => {
  const cached = imageCache.get(`proxy_${req.params.id}`);

  if (!cached) return res.status(404).send("Not found");

  const response = await axios({
    url: cached.originalUrl,
    responseType: "arraybuffer",
  });

  const type = response.headers["content-type"];
  const buffer = Buffer.from(response.data);

  if (type.startsWith("image/")) {
    // Simpan ke file
    const filename = uuidv4() + ".jpg";
    const filePath = path.join(UPLOAD_DIR, filename);
    fs.writeFileSync(filePath, buffer);

    const localPath = `/uploads/whatsapp-media/${filename}`;

    // UPDATE DB supaya frontend pakai file lokal
    if (cached.message_id) {
      await db.query(`UPDATE messages SET media_url = $1 WHERE id = $2`, [
        localPath,
        cached.message_id,
      ]);
      console.log("📁 Message updated to local file:", localPath);
    }

    // Update cache jadi file
    imageCache.set(filename, {
      buffer,
      contentType: type,
      timestamp: Date.now(),
    });

    res.set("Content-Type", type);
    return res.send(buffer);
  }

  res.status(404).send("Media expired");
});

// ========== MEDIA CACHE ENDPOINT (serve dari memory cache) ==========
app.get("/api/media-cache/:filename", (req, res) => {
  const { filename } = req.params;

  console.log("📦 Cache request:", filename);

  const cached = imageCache.get(filename);

  if (!cached || !cached.buffer) {
    console.error("❌ Not found in cache:", filename);
    return res.status(404).json({
      error: "Image not found in cache",
      message: "Try accessing from /uploads/whatsapp-media/",
    });
  }

  console.log("✅ Serving from memory cache");
  res.set("Content-Type", cached.contentType);
  res.set("Cache-Control", "public, max-age=3600");
  return res.send(cached.buffer);
});

app.get("/api/chats", async (req, res) => {
  const { status = "open", search = "", limit = 20, offset = 0 } = req.query;
  try {
    const result = await db.query(
      `SELECT id, wa_number, sender_name, last_message, last_message_at, status
       FROM conversations
       WHERE status = $1 AND (sender_name ILIKE $2 OR wa_number ILIKE $2)
       ORDER BY last_message_at DESC NULLS LAST
       LIMIT $3 OFFSET $4`,
      [status, `%${search}%`, limit, offset],
    );
    return res.json(result.rows);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ status: "error" });
  }
});

app.get("/api/chats/:conversation_id", async (req, res) => {
  const { conversation_id } = req.params;
  try {
    const result = await db.query(
      `SELECT id, wa_number, sender_name, status, created_at
       FROM conversations WHERE id = $1`,
      [conversation_id],
    );
    if (result.rowCount === 0) {
      return res.status(404).json({ status: "not found" });
    }
    return res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ status: "error" });
  }
});

app.get("/api/chats/:conversation_id/messages", async (req, res) => {
  const { conversation_id } = req.params;
  const { limit = 50, offset = 0 } = req.query;
  try {
    const result = await db.query(
      `SELECT id, direction, type, message, media_url, created_at
       FROM messages
       WHERE conversation_id = $1
       ORDER BY created_at ASC
       LIMIT $2 OFFSET $3`,
      [conversation_id, limit, offset],
    );
    return res.json(result.rows);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ status: "error" });
  }
});

app.delete("/api/chats/:conversation_id", async (req, res) => {
  const { conversation_id } = req.params;
  try {
    const result = await db.query(
      `UPDATE conversations SET status = 'archived' WHERE id = $1`,
      [conversation_id],
    );
    if (result.rowCount === 0) {
      return res.status(404).json({ status: "not found" });
    }
    const io = req.app.get("io");
    io.emit("chat:deleted", { conversation_id });
    return res.json({ status: "pesan berhasil dipindahkan ke archived" });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ status: "error" });
  }
});

// ========== CACHE INFO ENDPOINT (untuk monitoring) ==========
app.get("/api/cache/info", (req, res) => {
  const cacheInfo = {
    total_entries: imageCache.size,
    entries: [],
  };

  for (const [key, value] of imageCache.entries()) {
    cacheInfo.entries.push({
      key: key,
      type: value.type || "image",
      size: value.buffer ? value.buffer.length : 0,
      age_minutes: Math.floor((Date.now() - value.timestamp) / 1000 / 60),
    });
  }

  return res.json(cacheInfo);
});

app.get("/test-download", async (req, res) => {
  try {
    const url = "https://app.whacenter.com/api/media?path=XXXX";

    const response = await axios({
      url,
      responseType: "arraybuffer",
      headers: {
        "User-Agent": "Mozilla/5.0",
        Referer: "https://app.whacenter.com/",
      },
    });

    res.set("Content-Type", response.headers["content-type"]);
    res.send(response.data);
  } catch (err) {
    console.error(err.response?.status, err.message);
    res.status(500).send("Failed");
  }
});
