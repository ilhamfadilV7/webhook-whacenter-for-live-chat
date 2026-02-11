const express = require("express");
const router = express.Router();
const chatController = require("../controllers/chat.controller");

router.get("/chats", chatController.getChats);
router.get("/chats/:id/messages", chatController.getMessages);
router.post("/chats/:id/reply", chatController.reply);
router.get("/chats/:id", chatController.getChatById);

module.exports = router;
