const axios = require("axios");
const fs = require("fs");
const path = require("path");
const { v4: uuidv4 } = require("uuid");
const imageCache = require("../utils/imageCache");

const UPLOAD_DIR = path.join(__dirname, "..", "uploads", "whatsapp-media");

async function downloadAndSave(mediaUrl) {
  const response = await axios({
    url: mediaUrl,
    responseType: "arraybuffer",
    timeout: 8000,
    headers: {
      "User-Agent": "Mozilla/5.0",
      Referer: "https://app.whacenter.com/",
    },
  });

  const contentType = response.headers["content-type"];

  if (!contentType.startsWith("image/")) {
    return null;
  }

  const ext = contentType.includes("png") ? ".png" : ".jpg";
  const filename = uuidv4() + ext;
  const filePath = path.join(UPLOAD_DIR, filename);

  fs.writeFileSync(filePath, response.data);

  imageCache.set(filename, {
    buffer: response.data,
    contentType,
    timestamp: Date.now(),
  });

  return `/uploads/whatsapp-media/${filename}`;
}

module.exports = {
  downloadAndSave,
};
