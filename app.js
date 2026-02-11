const express = require("express");
const path = require("path");
const morgan = require("morgan");

const mediaRoutes = require("./routes/media.route");
const chatRoutes = require("./routes/chat.route");
const webhookRoutes = require("./routes/webhook.route");

const app = express();

app.use(express.json());
app.use(morgan("dev"));

app.use("/uploads", express.static(path.join(__dirname, "uploads")));

app.use("/api", mediaRoutes);
app.use("/api", chatRoutes);
app.use("/api", webhookRoutes);

module.exports = app;
