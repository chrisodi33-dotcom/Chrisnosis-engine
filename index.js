import express from "express";
import pino from "pino";
import {
  default as makeWASocket,
  DisconnectReason,
  useMultiFileAuthState
} from "@whiskeysockets/baileys";

const app = express();
app.use(express.json());

const PORT = Number(process.env.PORT || 10000);
const BOT_NAME = process.env.BOT_NAME || "Chrisnosis";
const OWNER_NAME = process.env.OWNER_NAME || "Solomon Chris";
const OWNER_NUMBER = String(process.env.OWNER_NUMBER || "").replace(/\D/g, "");
const SESSION_DIR = process.env.SESSION_DIR || "./auth";

let sock = null;
let connecting = false;
let lastPairingCode = null;
let lastError = null;
let connected = false;

const logger = pino({ level: process.env.LOG_LEVEL || "info" });

const ownerCommands = new Set([
  "mode","settings","setprefix","delprefix","info","setbotbio","autobio",
  "autostatus","autoreact","autotyping","autorecording","anticall",
  "antidelete","antideletestatus","addsudo","delsudo","sudolist","block",
  "unblock","ban","unban","join","leave","archive","unarchive","chatpin",
  "unpin","clearsession","cleartmp"
]);

const aiCommands = new Set(["ai","gpt","imagine","imageedit","tocartoon"]);
const groupCommands = new Set([
  "add","kick","promote","demote","mute","unmute","lockgroup","unlockgroup",
  "revoke","grouplink","setname","setdesc","groupinfo","staff","tagall",
  "tag","hidetag","tagadmins","welcome","goodbye","rules","poll","antilink",
  "antitag","antispam","antibadword","slowmode","warn","warnings","resetwarn"
]);
const downloaderCommands = new Set(["play","ytmp4","tiktok"]);
const converterCommands = new Set([
  "sticker","simage","toimg","removebg","upscale","blur","meme","crop",
  "circle","round","ttp","brat","tomp4","tomp3"
]);
const gameCommands = new Set([
  "trivia","scramble","wordle","hangman","guess","tictactoe","rps","truth",
  "dare","riddle","8ball","dice","coin","random"
]);
const toolCommands = new Set([
  "calc","qrcode","shorturl","hash","base64","binary","timestamp","currency",
  "weather","news","reminder","count","reverse","age","device","google",
  "define","ocr","wiki","ytsearch"
]);
const funCommands = new Set([
  "joke","fact","quote","compliment","roast","ship","simp","shayari",
  "goodnight","question"
]);

function parseCommand(text = "") {
  const trimmed = text.trim();
  if (!trimmed.startsWith(".") && !trimmed.startsWith("#")) return null;
  const body = trimmed.slice(1).trim();
  if (!body) return null;
  const [command, ...args] = body.split(/\s+/);
  return { prefix: trimmed[0], command: command.toLowerCase(), args };
}

function senderNumber(jid = "") {
  return jid.split(":")[0].split("@")[0].replace(/\D/g, "");
}

function isOwner(jid) {
  return OWNER_NUMBER && senderNumber(jid) === OWNER_NUMBER;
}

function commandReply(cmd, args, owner) {
  if (ownerCommands.has(cmd) && !owner) return "Owner-only command.";
  if (groupCommands.has(cmd)) return "Group command received. Full group handler will be enabled in the next engine module.";
  if (aiCommands.has(cmd)) return `AI command "${cmd}" received. AI provider connection is not configured yet.`;
  if (downloaderCommands.has(cmd)) return `Downloader command "${cmd}" received. Use only for content you have permission to download.`;
  if (converterCommands.has(cmd)) return `Converter command "${cmd}" received.`;
  if (gameCommands.has(cmd)) return `Game command "${cmd}" received.`;
  if (toolCommands.has(cmd)) return `Tool command "${cmd}" received.`;
  if (funCommands.has(cmd)) return `Fun command "${cmd}" received.`;

  switch (cmd) {
    case "ping": return "Pong! Chrisnosis is online.";
    case "alive": return `Chrisnosis is online. Mode: command-only. Prefixes: . and #.`;
    case "owner": return `Owner: ${OWNER_NAME}`;
    case "help": return "Chrisnosis command system is online. Use .ping or #ping.";
    default: return `Unknown command: ${cmd}`;
  }
}

async function startWhatsApp() {
  if (connecting || connected) return;
  connecting = true;
  lastError = null;

  try {
    const { state, saveCreds } = await useMultiFileAuthState(SESSION_DIR);
    sock = makeWASocket({
      auth: state,
      logger,
      printQRInTerminal: false,
      browser: [BOT_NAME, "Chrome", "1.0.0"]
    });

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", async ({ connection, lastDisconnect }) => {
      if (connection === "open") {
        connected = true;
        connecting = false;
        lastPairingCode = null;
        logger.info("WhatsApp connected");
      } else if (connection === "close") {
        connected = false;
        connecting = false;
        const code = lastDisconnect?.error?.output?.statusCode;
        lastError = String(lastDisconnect?.error || "connection closed");
        if (code !== DisconnectReason.loggedOut) {
          setTimeout(() => startWhatsApp(), 3000);
        }
      }
    });

    sock.ev.on("messages.upsert", async ({ messages }) => {
      for (const message of messages) {
        const text = message?.message?.conversation
          || message?.message?.extendedTextMessage?.text
          || "";
        const parsed = parseCommand(text);
        if (!parsed) continue;

        const jid = message.key?.remoteJid || "";
        const owner = isOwner(message.key?.participant || jid);
        const reply = commandReply(parsed.command, parsed.args, owner);

        try {
          await sock.sendMessage(jid, { text: reply });
        } catch (err) {
          lastError = String(err);
        }
      }
    });
  } catch (err) {
    connecting = false;
    connected = false;
    lastError = String(err);
    logger.error(err);
  }
}

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "chrisnosis-engine" });
});

app.get("/status", (_req, res) => {
  res.json({
    ok: true,
    bot: BOT_NAME,
    status: connected ? "connected" : connecting ? "connecting" : "engine-ready",
    connected,
    commandOnly: true,
    prefixes: [".", "#"],
    modes: ["private", "groups"],
    pairingAvailable: Boolean(sock && !connected),
    lastError
  });
});

app.post("/pair", async (req, res) => {
  const phone = String(req.body?.phone || "").replace(/\D/g, "");
  if (!phone) return res.status(400).json({ ok: false, error: "phone-required" });

  try {
    await startWhatsApp();
    if (!sock) return res.status(503).json({ ok: false, error: "socket-not-ready" });
    if (connected) return res.json({ ok: true, status: "already-connected" });

    lastPairingCode = await sock.requestPairingCode(phone);
    return res.json({ ok: true, pairingCode: lastPairingCode, status: "pairing-code-ready" });
  } catch (err) {
    lastError = String(err);
    return res.status(500).json({ ok: false, error: "pairing-failed" });
  }
});

app.listen(PORT, () => {
  logger.info(`${BOT_NAME} engine listening on ${PORT}`);
  startWhatsApp();
});
