const imageCache = require("../utils/imageCache");

exports.getCacheInfo = (req, res) => {
  const info = {
    total_entries: imageCache.size,
    entries: [],
  };

  for (const [key, value] of imageCache.entries()) {
    info.entries.push({
      key,
      type: value.type || "image",
      size: value.buffer ? value.buffer.length : 0,
      age_minutes: Math.floor((Date.now() - value.timestamp) / 1000 / 60),
    });
  }

  res.json(info);
};
