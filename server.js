require("dotenv").config();
const http = require("http");
const app = require("./app");

const server = http.createServer(app);

server.listen(3030, "0.0.0.0", () => {
  console.log("Server running on port 3030");
});
