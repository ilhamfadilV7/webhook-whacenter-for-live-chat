const db = require("../src/config/database");
const axios = require("axios");

exports.getChats = async (req, res) => {
  const { status = "open", search = "", limit = 20, offset = 0 } = req.query;

  try {
    const result = await db.query(
      `SELECT id, wa_number, sender_name, last_message, last_message_at, status
       FROM conversations
       WHERE status = $1
       AND (sender_name ILIKE $2 OR wa_number ILIKE $2)
       ORDER BY last_message_at DESC NULLS LAST
       LIMIT $3 OFFSET $4`,
      [status, `%${search}%`, limit, offset],
    );

    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ status: "error" });
  }
};

exports.getMessages = async (req, res) => {
  const { id } = req.params;
  const { limit = 50, offset = 0 } = req.query;

  try {
    const result = await db.query(
      `SELECT id, direction, type, message, media_url, created_at
       FROM messages
       WHERE conversation_id = $1
       ORDER BY created_at ASC
       LIMIT $2 OFFSET $3`,
      [id, limit, offset],
    );

    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ status: "error" });
  }
};

exports.reply = async (req, res) => {
  const { id } = req.params;
  const { message } = req.body;

  if (!message) {
    return res.status(400).json({ status: "message required" });
  }

  try {
    const convoRes = await db.query(
      "SELECT * FROM conversations WHERE id = $1",
      [id],
    );

    if (convoRes.rowCount === 0) {
      return res.status(404).json({ status: "conversation not found" });
    }

    const conversation = convoRes.rows[0];

    await axios.post("https://app.whacenter.com/api/send", {
      device_id: process.env.WHACENTER_DEVICE_ID,
      number: conversation.wa_number,
      message,
    });

    await db.query(
      `INSERT INTO messages
       (id, conversation_id, direction, wa_number, message, message_type, type)
       VALUES (gen_random_uuid(), $1, 'outgoing', $2, $3, 'text', 'text')`,
      [conversation.id, conversation.wa_number, message],
    );

    await db.query(
      `UPDATE conversations
       SET last_message = $1, last_message_at = NOW()
       WHERE id = $2`,
      [message, conversation.id],
    );

    res.status(200).json({
      success: true,
      message: "Pesan sukses terkirim",
      data: {
        conversation_id: conversation.id,
        wa_number: conversation.wa_number,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      success: false,
      message: "Failed to send message",
      error: err.message,
    });
  }
};

exports.getChatById = async (req, res) => {
  const { id } = req.params;

  console.log("GET CHAT BY ID:", id);

  try {
    const result = await db.query(
      `SELECT id, wa_number, sender_name, status, created_at
       FROM conversations
       WHERE id = $1`,
      [id],
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ status: "not found" });
    }

    return res.json(result.rows[0]);
  } catch (err) {
    console.error("getChatById error:", err);
    return res.status(500).json({ status: "error" });
  }
};
