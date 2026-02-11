const express = require("express");
const router = express.Router();
const mediaController = require("../controllers/media.controller");

router.get("/media-proxy/:id", mediaController.mediaProxy);

module.exports = router;
