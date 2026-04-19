const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const cors = require("cors");
const { verifyToken, verifyJwtToken } = require("./authMiddleware");

const app = express();
const allowedOrigins = (
  process.env.CORS_ORIGINS ||
  "https://dc0ozeu89x61.cloudfront.net,https://dc0oze0u89x61.cloudfront.net,http://localhost:3000,http://localhost:3001"
)
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const corsOptions = {
  origin: (origin, callback) => {
    if (!origin) {
      callback(null, true);
      return;
    }

    if (allowedOrigins.includes("*") || allowedOrigins.includes(origin)) {
      callback(null, true);
      return;
    }

    callback(new Error("CORS blocked for this origin"));
  },
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
  credentials: true,
};

app.use(cors(corsOptions));
app.options(/.*/, cors(corsOptions));
app.use(express.json());

const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"],
  },
});

const rooms = {}; // { roomId: { socketId: { x, z } } }
const socketRooms = {}; // { socketId: roomId }
const roomHosts = {}; // { roomId: hostSocketId }
const roomHostEmails = {}; // { roomId: hostEmail }
const randomSpawn = () => (Math.random() - 0.5) * 10;
const PORT = Number(process.env.PORT) || 5000;

const emitRoomUserCount = (roomId) => {
  if (!roomId || !rooms[roomId]) return;
  io.to(roomId).emit("userCount", Object.keys(rooms[roomId]).length);
};

app.get("/", (req, res) => {
  res.send("Backend running 🚀");
});

app.post("/api/login", (req, res) => {
  const rawEmail = (req.body?.email || "").toString().trim().toLowerCase();

  if (!rawEmail) {
    return res.status(400).json({ message: "Email is required" });
  }

  return res.json({
    message: "Login endpoint reachable",
    email: rawEmail,
  });
});

app.get("/api/secure-data", verifyToken, (req, res) => {
  res.json({
    message: "You are authenticated ✅",
    user: req.user,
  });
});

app.get("/api/presence/:email", (req, res) => {
  const rawEmail = decodeURIComponent(req.params.email || "")
    .trim()
    .toLowerCase();

  if (!rawEmail) {
    return res
      .status(400)
      .json({ message: "Email is required", inUse: false, rooms: [] });
  }

  const roomsWithEmail = Object.entries(rooms)
    .filter(([, members]) =>
      Object.values(members || {}).some(
        (user) => (user?.email || "").toLowerCase() === rawEmail,
      ),
    )
    .map(([roomId]) => roomId);

  return res.json({
    inUse: roomsWithEmail.length > 0,
    rooms: roomsWithEmail,
  });
});

io.use(async (socket, next) => {
  try {
    const rawToken =
      socket.handshake.auth?.token || socket.handshake.headers?.authorization;
    const decoded = await verifyJwtToken(rawToken);
    socket.user = decoded;
    next();
  } catch (error) {
    next(new Error("Unauthorized"));
  }
});

io.on("connection", (socket) => {
  console.log("User connected:", socket.id);

  socket.on("join-room", (data) => {
    const roomId = typeof data === "string" ? data : data.roomId;
    const username =
      typeof data === "string" ? "User" : data.username || "User";
    const payloadEmail = typeof data === "object" ? data.email : "";
    const tokenEmail =
      socket.user?.email ||
      socket.user?.["cognito:username"] ||
      socket.user?.username ||
      "";
    const participantEmail =
      (payloadEmail || tokenEmail || "").toString().trim().toLowerCase() ||
      "unknown";
    const requestedSpawn = typeof data === "string" ? null : data.spawn;
    const isHostRequest = Boolean(typeof data === "object" && data.isHost);
    const x = Number.isFinite(requestedSpawn?.x)
      ? requestedSpawn.x
      : randomSpawn();
    const z = Number.isFinite(requestedSpawn?.z)
      ? requestedSpawn.z
      : randomSpawn();

    socket.join(roomId);
    socketRooms[socket.id] = roomId;

    if (!rooms[roomId]) {
      rooms[roomId] = {};
    }

    const duplicateEmailUser = Object.entries(rooms[roomId]).find(
      ([memberId, userData]) =>
        memberId !== socket.id &&
        userData?.email &&
        participantEmail &&
        userData.email.toLowerCase() === participantEmail.toLowerCase(),
    );

    if (duplicateEmailUser) {
      socket.emit(
        "join-error",
        "This email is already logged in to this meeting. Please use another account.",
      );
      return;
    }

    if (
      !roomHostEmails[roomId] &&
      participantEmail &&
      participantEmail !== "unknown"
    ) {
      roomHostEmails[roomId] = participantEmail;
    }

    if (
      isHostRequest &&
      roomHostEmails[roomId] &&
      participantEmail &&
      roomHostEmails[roomId].toLowerCase() !== participantEmail.toLowerCase()
    ) {
      socket.emit(
        "join-error",
        "Host already exists for this meeting. Only the original host account can enter as host.",
      );
      return;
    }

    if (!roomHosts[roomId] || isHostRequest) {
      roomHosts[roomId] = socket.id;
    }

    Object.keys(rooms[roomId]).forEach((memberId) => {
      if (rooms[roomId][memberId]) {
        rooms[roomId][memberId].isHost = false;
      }
    });

    const isHost = roomHosts[roomId] === socket.id;

    rooms[roomId][socket.id] = {
      x,
      z,
      username,
      email: participantEmail,
      joinedAt: Date.now(),
      isHost,
      audioEnabled: true,
      videoEnabled: true,
    };

    const otherUsers = Object.keys(rooms[roomId]).filter(
      (userId) => userId !== socket.id,
    );

    socket.emit("all-users", otherUsers);

    // Send only to that room
    io.to(roomId).emit("users-update", rooms[roomId]);
    emitRoomUserCount(roomId);
    socket.to(roomId).emit("userJoined", username);
  });

  socket.on("self-media-state", (state) => {
    const roomId = socketRooms[socket.id];

    if (!roomId || !rooms[roomId] || !rooms[roomId][socket.id]) return;

    if (typeof state.audioEnabled === "boolean") {
      rooms[roomId][socket.id].audioEnabled = state.audioEnabled;
    }

    if (typeof state.videoEnabled === "boolean") {
      rooms[roomId][socket.id].videoEnabled = state.videoEnabled;
    }

    io.to(roomId).emit("users-update", rooms[roomId]);
  });

  socket.on("host-control-user-media", (payload) => {
    const roomId = socketRooms[socket.id];

    if (!roomId || !rooms[roomId]) return;
    if (roomHosts[roomId] !== socket.id) return;

    const targetUserId = payload?.targetUserId;

    if (!targetUserId || !rooms[roomId][targetUserId]) return;

    const updates = {};

    if (typeof payload.audioEnabled === "boolean") {
      updates.audioEnabled = payload.audioEnabled;
      rooms[roomId][targetUserId].audioEnabled = payload.audioEnabled;
    }

    if (typeof payload.videoEnabled === "boolean") {
      updates.videoEnabled = payload.videoEnabled;
      rooms[roomId][targetUserId].videoEnabled = payload.videoEnabled;
    }

    io.to(targetUserId).emit("apply-media-control", updates);
    io.to(roomId).emit("users-update", rooms[roomId]);
  });

  socket.on("muteAll", () => {
    const roomId = socketRooms[socket.id];
    if (!roomId || !rooms[roomId]) return;
    if (roomHosts[roomId] !== socket.id) return;

    Object.keys(rooms[roomId]).forEach((userId) => {
      if (userId !== socket.id && rooms[roomId][userId]) {
        rooms[roomId][userId].audioEnabled = false;
      }
    });

    socket.to(roomId).emit("mute");
    io.to(roomId).emit("users-update", rooms[roomId]);
  });

  socket.on("stopVideoAll", () => {
    const roomId = socketRooms[socket.id];
    if (!roomId || !rooms[roomId]) return;
    if (roomHosts[roomId] !== socket.id) return;

    Object.keys(rooms[roomId]).forEach((userId) => {
      if (userId !== socket.id && rooms[roomId][userId]) {
        rooms[roomId][userId].videoEnabled = false;
      }
    });

    socket.to(roomId).emit("stopVideo");
    io.to(roomId).emit("users-update", rooms[roomId]);
  });

  socket.on("sending-signal", (payload) => {
    io.to(payload.userToSignal).emit("user-joined", {
      signal: payload.signal,
      callerID: payload.callerID,
    });
  });

  socket.on("returning-signal", (payload) => {
    io.to(payload.callerID).emit("receiving-returned-signal", {
      signal: payload.signal,
      id: socket.id,
    });
  });

  socket.on("move", (pos) => {
    const roomId = socketRooms[socket.id];

    if (roomId && rooms[roomId] && rooms[roomId][socket.id]) {
      const prev = rooms[roomId][socket.id];
      rooms[roomId][socket.id] = {
        ...prev,
        x: pos.x,
        z: pos.z,
      };

      io.to(roomId).emit("users-update", rooms[roomId]);
    }
  });

  socket.on("chat", (msg) => {
    const roomId = socketRooms[socket.id];
    if (!roomId) return;
    io.to(roomId).emit("chat", msg);
  });

  socket.on("disconnect", () => {
    const roomId = socketRooms[socket.id];

    if (roomId && rooms[roomId] && rooms[roomId][socket.id]) {
      delete rooms[roomId][socket.id];

      if (Object.keys(rooms[roomId]).length === 0) {
        io.to(roomId).emit("userCount", 0);
        delete rooms[roomId];
        delete roomHosts[roomId];
        delete roomHostEmails[roomId];
      } else {
        if (roomHosts[roomId] === socket.id) {
          const [newHostId] = Object.keys(rooms[roomId]);
          roomHosts[roomId] = newHostId;

          if (rooms[roomId][newHostId]) {
            rooms[roomId][newHostId].isHost = true;
            roomHostEmails[roomId] =
              rooms[roomId][newHostId].email || roomHostEmails[roomId];
          }
        }

        io.to(roomId).emit("users-update", rooms[roomId]);
        emitRoomUserCount(roomId);
      }

      delete socketRooms[socket.id];

      console.log("User disconnected:", socket.id);
      return;
    }

    delete socketRooms[socket.id];

    console.log("User disconnected:", socket.id);
  });
});

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error(
      `Port ${PORT} is already in use. Stop the existing backend or start this one on a different PORT.`,
    );
    process.exit(1);
  }

  throw error;
});

server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
