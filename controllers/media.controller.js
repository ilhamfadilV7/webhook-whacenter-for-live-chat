const axios = require("axios");
const fs = require("fs");
const path = require("path");
const { v4: uuidv4 } = require("uuid");
const imageCache = require("../utils/imageCache");
const db = require("../src/config/database");

const UPLOAD_DIR = path.join(__dirname, "..", "uploads", "whatsapp-media");

exports.mediaProxy = async (req, res) => {
  const cached = imageCache.get(`proxy_${req.params.id}`);
  if (!cached) return res.status(404).send("Not found");

  try {
    const response = await axios({
      url: cached.originalUrl,
      responseType: "arraybuffer",
    });

    const type = response.headers["content-type"];
    if (!type.startsWith("image/")) {
      return res.status(404).send("Expired");
    }

    const filename = uuidv4() + ".jpg";
    const filePath = path.join(UPLOAD_DIR, filename);
    fs.writeFileSync(filePath, response.data);

    const localPath = `/uploads/whatsapp-media/${filename}`;

    if (cached.message_id) {
      await db.query(`UPDATE messages SET media_url = $1 WHERE id = $2`, [
        localPath,
        cached.message_id,
      ]);
    }

    res.set("Content-Type", type);
    res.send(response.data);
  } catch (err) {
    res.status(500).send("Proxy failed");
  }
};
