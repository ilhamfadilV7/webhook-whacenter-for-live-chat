const { v4: uuidv4 } = require("uuid");
const db = require("../src/config/database");
const imageCache = require("../utils/imageCache");
const { downloadAndSave } = require("../services/media.service");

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

    if (senderName && conversation.sender_name !== senderName) {
      await db.query(
        "UPDATE conversations SET sender_name = $1 WHERE id = $2",
        [senderName, conversation.id],
      );
      conversation.sender_name = senderName;
    }

    return conversation;
  }

  const insert = await db.query(
    `INSERT INTO conversations
     (id, wa_number, sender_name, device_id, status)
     VALUES ($1,$2,$3,$4,'open')
     RETURNING *`,
    [uuidv4(), waNumber, senderName || waNumber, deviceId],
  );

  return insert.rows[0];
}

async function saveIncomingMessage(data) {
  await db.query(
    `INSERT INTO messages
     (id, conversation_id, direction, wa_number, type, message_type, message, media_url, raw_payload)
     VALUES ($1,$2,'incoming',$3,$4,$5,$6,$7,$8)`,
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

exports.handleWebhook = async (req, res) => {
  console.log("=== WEBHOOK ===");
  console.log(JSON.stringify(req.body, null, 2));

  const { from, message, media, device_id } = req.body;

  if (!from || (!message && !media)) {
    return res.status(400).json({ status: "invalid payload" });
  }

  let msgType = "text";
  let content = message;
  let localMediaPath = null;

  try {
    const messageId = uuidv4();

    // ===== MEDIA =====
    if (media) {
      msgType = "image";
      content = null;

      // coba download langsung
      const savedPath = await downloadAndSave(media);

      if (savedPath) {
        localMediaPath = savedPath;
      } else {
        // fallback proxy
        const proxyId = uuidv4();
        localMediaPath = `/api/media-proxy/${proxyId}`;

        imageCache.set(`proxy_${proxyId}`, {
          originalUrl: media,
          timestamp: Date.now(),
          type: "proxy",
          message_id: messageId,
        });
      }
    }

    // ===== CONVERSATION =====
    const conversation = await getOrCreateConversation(
      from,
      device_id || "unknown",
      req.body,
    );

    // ===== SAVE MESSAGE =====
    await saveIncomingMessage({
      id: messageId,
      conversation_id: conversation.id,
      wa_number: from,
      type: msgType,
      text: content,
      media_url: localMediaPath,
      raw: req.body,
    });

    // update last message
    const preview = msgType === "image" ? "📷 [IMAGE]" : content;

    await db.query(
      `UPDATE conversations
       SET last_message = $1, last_message_at = NOW()
       WHERE id = $2`,
      [preview, conversation.id],
    );

    return res.json({ status: "ok" });
  } catch (err) {
    console.error("Webhook error:", err);
    return res.status(500).json({ status: "error" });
  }
};
