// Controls Sony WH-1000XM6 headphones from the menu bar.
//
// Sony does not document how its app talks to the headphones. What is used here
// was worked out by others, and tried on a WH-1000XM6 with firmware 3.1.5:
//   https://github.com/sarzgit/muffle (MIT)
//   https://github.com/mos9527/SonyHeadphonesClient (MIT)

const SERVICE = "956c7b26-d49a-4ba8-b03f-b17d393cb6e2";
const MODEL = "WH-1000XM6";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const REPLY_TIMEOUT = 3 * SECOND;
const BATTERY_INTERVAL = 5 * MINUTE;
// Between attempts to reach the controls. The headphones let only one app at a
// time have them, so they can be taken by the one on the phone for long.
const RETRY = [1, 3, 10, 30, 60].map((seconds) => seconds * SECOND);
const LOW_BATTERY = [10, 20];

// In the order and with the symbols of AirPods. `short` is for the menu.
const MODES = [
  { id: "off", title: sunmao.translate("Off"), short: sunmao.translate("Off"), symbol: "person.fill" },
  {
    id: "ambient", title: sunmao.translate("Ambient Sound"), short: sunmao.translate("Ambient"),
    symbol: "person.open.fill",
  },
  {
    id: "adaptive", title: sunmao.translate("Adaptive"), short: sunmao.translate("Adaptive"),
    symbol: "person.and.sparkles.fill",
  },
  {
    id: "cancelling", title: sunmao.translate("Noise Cancelling"), short: sunmao.translate("Cancelling"),
    symbol: "person.closed.fill",
  },
];
// The headphones send the codes without names.
const PRESETS = new Map([
  [0x00, sunmao.translate("Off")],
  [0x30, sunmao.translate("Heavy")],
  [0x31, sunmao.translate("Clear")],
  [0x32, sunmao.translate("Hard")],
  [0x33, sunmao.translate("Soft")],
  [0x20, sunmao.translate("Game")],
  [0xa0, sunmao.translate("Manual")],
  [0xa1, sunmao.translate("Custom {number}", { number: 1 })],
  [0xa2, sunmao.translate("Custom {number}", { number: 2 })],
]);

// MARK: What is said to the headphones

const READ = {
  hello: [0x00, 0x00],
  model: [0x04, 0x01],
  battery: [0x22, 0x00],
  noise: [0x66, 0x19],
  presets: [0x50, 0x00, 0x01],
  equalizer: [0x56, 0x00],
  upscaling: [0xe6, 0x01],
};
const READS = new Set(Object.values(READ).map(String));

/**
 * Whether a command may be sent. Others exist that reset the headphones or
 * replace their firmware, so everything that is not known to be harmless is
 * refused, down to the last byte.
 */
function isAllowed(body) {
  const [command, type, a, b, c, d, e, f, g] = body;
  const flags = (...values) => values.every((value) => value === 0 || value === 1);
  switch (command) {
    case 0x68:
      return body.length === 9 && type === 0x19 && a === 1 && flags(b, c, d, f) && e >= 1 && e <= 20 && g >= 0 && g <= 2;
    case 0x58:
      return body.length === 4 && type === 0 && PRESETS.has(a) && b === 0;
    case 0xe8:
      return body.length === 3 && type === 1 && flags(a);
    default:
      return READS.has(String(body));
  }
}

const noiseCommand = ({ mode, level, voice, sensitivity }) => {
  const hears = mode === "ambient" || mode === "adaptive";
  return [0x68, 0x19, 1, +(mode !== "off"), +hears, +(hears && voice), level, +(mode === "adaptive"), sensitivity];
};

/** From an answer (67) or a report (69). Null for anything unexpected. */
function parseNoise(body) {
  const [command, type, isFinal, on, hears, voice, level, adaptive, sensitivity] = body;
  if (body.length < 9 || (command !== 0x67 && command !== 0x69) || type !== 0x19 || isFinal !== 1) return null;
  if (on > 1 || hears > 1 || voice > 1 || level > 20) return null;
  const mode = !on ? "off" : !hears ? "cancelling" : adaptive === 1 ? "adaptive" : "ambient";
  return { mode, level: Math.max(level, 1), voice: voice === 1, sensitivity: sensitivity <= 2 ? sensitivity : 0 };
}

/** From an answer (23) or a report (25). */
function parseBattery(body) {
  const [command, type, percent, charging] = body;
  if (body.length < 4 || (command !== 0x23 && command !== 0x25) || type !== 0 || percent > 100) return null;
  return { percent, charging: charging === 1 };
}

/** From an answer (57) or a report (59). The levels are from 0 to 12, 6 being 0 dB. */
function parseEqualizer(body) {
  const [command, type, preset, count, ...levels] = body;
  if ((command !== 0x57 && command !== 0x59) || type !== 0 || !PRESETS.has(preset) || levels.length !== count) return null;
  return { preset, curve: count > 1 && levels.every((level) => level <= 12) ? levels.map((level) => level / 6 - 1) : null };
}

const isHello = (body) => body.length === 8 && body[0] === 1 && body[1] === 0 && body[6] === 0;
const parseModel = (body) => String.fromCharCode(...body.slice(3, 3 + body[2]));

function parsePresets(body) {
  const codes = [];
  for (let at = 5; codes.length < body[4] && at + 1 < body.length; at += 2 + body[at + 1]) codes.push(body[at]);
  return codes.filter((code) => PRESETS.has(code));
}

// MARK: Frames: 3E, type, sequence, length in 4 bytes, body, checksum, 3C

const [START, END, ESCAPE] = [0x3e, 0x3c, 0x3d];
const [ACKNOWLEDGE, COMMAND] = [0x01, 0x0c];

function frame(type, sequence, body) {
  const inside = [type, sequence, 0, 0, body.length >> 8, body.length & 0xff, ...body];
  inside.push(inside.reduce((sum, byte) => sum + byte, 0) & 0xff);
  const escaped = inside.flatMap((byte) => (byte >= END && byte <= START ? [ESCAPE, byte & ~0x10] : [byte]));
  return [START, ...escaped, END];
}

/** Returns a function that is given bytes as they come and returns complete frames. */
function frameReader() {
  let inside = null;
  return (bytes) => {
    const frames = [];
    for (const byte of bytes) {
      if (byte === START) inside = [];
      else if (inside && byte === END) {
        const found = unframe(inside);
        if (found) frames.push(found);
        inside = null;
      } else if (inside && inside.length < 4096) inside.push(byte);
    }
    return frames;
  };
}

function unframe(escaped) {
  const bytes = [];
  for (let i = 0; i < escaped.length; i++) bytes.push(escaped[i] === ESCAPE ? escaped[++i] | 0x10 : escaped[i]);
  const checksum = bytes.pop();
  const length = ((bytes[2] << 24) | (bytes[3] << 16) | (bytes[4] << 8) | bytes[5]) >>> 0;
  if (bytes.length < 6 || length !== bytes.length - 6 || bytes[1] > 1) return null;
  if ((bytes.reduce((sum, byte) => sum + byte, 0) & 0xff) !== checksum) return null;
  return { type: bytes[0], sequence: bytes[1], body: bytes.slice(6) };
}

// MARK: The conversation: one command at a time, each acknowledged

/**
 * Opens the channel. `onReport` gets every body the headphones send, `onEnd` is
 * called once when the channel is no longer usable.
 */
async function openLink(id, onReport, onEnd) {
  const read = frameReader();
  const waiting = [];
  let current = null;
  let sequence = 0;
  let last = "";
  let isOpen = true;
  let channel = null;

  const end = () => {
    if (!isOpen) return;
    isOpen = false;
    if (channel !== null) sunmao.bluetooth.close(channel);
    clearTimeout(current?.timer);
    for (const command of [current, ...waiting]) command?.reject(new Error("the headphones stopped answering"));
    current = null;
    onEnd();
  };

  const next = () => {
    if (current || !waiting.length) return;
    current = waiting.shift();
    current.timer = setTimeout(end, REPLY_TIMEOUT);
    sunmao.bluetooth.send(channel, frame(COMMAND, sequence, current.body));
  };

  const finishIfDone = () => {
    if (!current?.acknowledged || !current.answer) return;
    const { resolve, answer, timer } = current;
    clearTimeout(timer);
    current = null;
    resolve(answer);
    next();
  };

  const receive = ({ type, sequence: received, body }) => {
    if (type === ACKNOWLEDGE) {
      if (!current || current.acknowledged || received !== 1 - sequence) return;
      sequence = received;
      current.acknowledged = true;
      // Settings are not answered; whoever changes one reads it afterwards.
      if (current.isSetting) current.answer = [];
      return finishIfDone();
    }
    sunmao.bluetooth.send(channel, frame(ACKNOWLEDGE, 1 - received, []));
    // Sent again when an acknowledgement got lost.
    const text = `${type} ${received} ${body}`;
    if (text === last || type !== COMMAND) return;
    last = text;
    onReport(body);
    if (current && !current.isSetting && !current.answer && body[0] === current.body[0] + 1) {
      if (body[0] !== 0x51 && body[1] !== current.body[1]) return;
      current.answer = body;
      finishIfDone();
    }
  };

  channel = await sunmao.bluetooth.open(id, {
    service: SERVICE,
    onData: (bytes) => {
      for (const found of read(bytes)) if (isOpen) receive(found);
    },
    onClose: end,
  });

  return {
    end,
    isBusy: () => current !== null || waiting.length > 0,
    /** Resolves with the answer, or with nothing for a setting. */
    send: (body) =>
      new Promise((resolve, reject) => {
        if (!isAllowed(body)) return reject(new Error(`refused to send ${body}`));
        if (!isOpen) return reject(new Error("the headphones are not connected"));
        waiting.push({ body, resolve, reject, isSetting: [0x58, 0x68, 0xe8].includes(body[0]) });
        next();
      }),
  };
}

// MARK: State

/** The headphones as macOS sees them: {id, name, connected, output}. */
let device = null;
let link = null;
let isOpening = false;
let isOtherModel = false;
let attempts = 0;
let retryTimer = null;
let levelTimer = null;
let noise = null;
let battery = null;
/** The preset in use. */
let preset = null;
/** By preset. The headphones tell only the one in use, so they are kept once seen. */
const curves = { 0: Array(10).fill(0), ...sunmao.storage.get("curves") };
/** The presets there are, and whether DSEE Extreme is on. */
let sound = null;
/** The preset asked for last, until the headphones answered. */
let expectedPreset = null;
/** The mode the menu or this script asked for, which needs no message. */
let expectedMode = null;
/** The limit in LOW_BATTERY the last card was about. */
let warnedAt = 100;
let isWelcoming = false;
let isFirstLook = true;

/** The menu bar item, only there while the headphones are connected. */
let item = null;

async function look() {
  let found;
  try {
    found = await sunmao.bluetooth.devices();
  } catch (error) {
    console.warn(error.message);
    // Nothing else would show why the plugin does nothing.
    if (isFirstLook) sunmao.ui.hud(error.userMessage ?? error.message, { symbol: "headphones.slash", duration: 4 });
    isFirstLook = false;
    return;
  }
  const wasConnected = device?.connected ?? false;
  // Other headphones by Sony offer the same service.
  device = found.sort((a, b) => rank(b) - rank(a))[0] ?? null;

  if (!device?.connected) {
    leave();
    isOtherModel = false;
  } else if (!wasConnected) {
    attempts = 0;
    if (!isFirstLook) welcome(device.id);
    retry();
  }
  isFirstLook = false;
  show();
}

const rank = (one) => (one.name.includes(MODEL) ? 2 : 0) + (one.connected ? 1 : 0);

/** Like the card of AirPods, with the battery if it is known in time. */
async function welcome(id) {
  isWelcoming = true;
  for (let i = 0; i < 12 && !batteryNow(); i++) await new Promise((done) => setTimeout(done, 250));
  isWelcoming = false;
  if (device?.id !== id || !device.connected) return;
  const charge = batteryNow();
  sunmao.ui.card({
    title: device.name, subtitle: sunmao.translate("Connected"), symbol: "headphones", level: charge?.percent,
  });
  // The card shows a low battery already.
  if (charge) warnedAt = limitFor(charge) ?? 100;
}

function leave() {
  clearTimeout(retryTimer);
  clearTimeout(levelTimer);
  levelTimer = null;
  const old = link;
  link = null;
  noise = battery = expectedMode = sound = expectedPreset = null;
  old?.end();
}

function retry() {
  clearTimeout(retryTimer);
  if (!device?.connected || link || isOtherModel) return;
  retryTimer = setTimeout(reach, RETRY[Math.min(attempts++, RETRY.length - 1)]);
}

/** Opens the controls and reads what the menu shows. */
async function reach() {
  if (isOpening || link || !device?.connected) return;
  isOpening = true;
  let opened = null;
  try {
    const { id } = device;
    opened = await openLink(id, report, () => {
      if (link !== opened) return;
      leave();
      retry();
      show();
    });
    // Nothing else before it is known who is listening.
    if (!isHello(await opened.send(READ.hello))) throw new Error("the headphones speak another protocol");
    const model = parseModel(await opened.send(READ.model));
    if (model !== MODEL) {
      isOtherModel = true;
      throw new Error(`${model} is not supported`);
    }
    if (device?.id !== id || !device.connected) throw new Error("the headphones were disconnected");
    link = opened;
    await link.send(READ.battery);
    await link.send(READ.noise);
    attempts = 0;
    console.info("controls: ready");
  } catch (error) {
    console.info(`controls: ${error.message}`);
    if (link === opened) link = null;
    noise = battery = null;
    opened?.end();
  }
  isOpening = false;
  retry();
  show();
  if (link) await readSound(link);
}

/** Everything the headphones say, answers as well as what they report by themselves. */
function report(body) {
  const newBattery = parseBattery(body);
  if (newBattery) {
    battery = newBattery;
    warnOfLowBattery();
    show();
  }
  const equalizer = parseEqualizer(body);
  if (equalizer) hearEqualizer(equalizer);
  const newNoise = parseNoise(body);
  if (!newNoise) return;
  const old = noise;
  noise = newNoise;
  // Changed with the button on the headphones, or on the phone.
  if (old && old.mode !== noise.mode && noise.mode !== expectedMode) announce();
  if (noise.mode === expectedMode) expectedMode = null;
  // Not while something is on its way: this may be about an older change.
  if (noise.mode === "ambient" && !levelTimer && link && !link.isBusy()) keepSettings();
  show();
}

function announce() {
  const mode = MODES.find(({ id }) => id === noise?.mode);
  if (mode) sunmao.ui.card({ title: mode.title, subtitle: device?.name, symbol: mode.symbol, duration: 2 });
}

const limitFor = ({ percent, charging }) => (charging ? undefined : LOW_BATTERY.find((limit) => percent <= limit));

function warnOfLowBattery() {
  if (isWelcoming) return;
  const limit = limitFor(battery);
  if (limit === undefined) {
    warnedAt = 100;
    return;
  }
  if (limit >= warnedAt) return;
  warnedAt = limit;
  if (!sunmao.settings.get("lowBattery")) return;
  sunmao.ui.card({
    title: device?.name ?? MODEL, subtitle: sunmao.translate("Low battery"), symbol: "headphones",
    level: battery.percent, duration: 6,
  });
}

// MARK: Noise control

async function setMode(mode, isFromMenu = false) {
  if (!link) return;
  const wanted = {
    mode,
    level: Math.round(sunmao.settings.get("level")),
    voice: sunmao.settings.get("voice"),
    sensitivity: noise?.sensitivity ?? 0,
  };
  expectedMode = mode;
  try {
    const using = link;
    // Both at once, so that no other command comes in between.
    await Promise.all([using.send(noiseCommand(wanted)), using.send(READ.noise)]);
    expectedMode = null;
    if (noise?.mode !== mode) sunmao.ui.hud(sunmao.translate("The headphones did not change"), { symbol: "headphones" });
    else if (!isFromMenu) announce();
  } catch (error) {
    expectedMode = null;
    console.warn(error.message);
    sunmao.ui.hud(sunmao.translate("The headphones did not change"), { symbol: "headphones" });
    // The menu shows the new mode already.
    show();
  }
}

function cycle() {
  if (!link || !noise) {
    sunmao.ui.hud(device?.connected ? trouble() : sunmao.translate("Not connected"), { symbol: "headphones.slash" });
    return;
  }
  const modes = ["cancelling", "adaptive", "ambient"];
  setMode(modes[(modes.indexOf(expectedMode ?? noise.mode) + 1) % modes.length]);
}

/** The settings show what is true, also after a change on the phone. */
function keepSettings() {
  if (sunmao.settings.get("level") !== noise.level) sunmao.settings.set("level", noise.level);
  if (sunmao.settings.get("voice") !== noise.voice) sunmao.settings.set("voice", noise.voice);
}

function applySettings() {
  clearTimeout(levelTimer);
  // The control in the settings goes through all values in between.
  levelTimer = setTimeout(() => {
    levelTimer = null;
    if (noise?.mode !== "ambient" && noise?.mode !== "adaptive") return;
    if (noise.level === sunmao.settings.get("level") && noise.voice === sunmao.settings.get("voice")) return;
    setMode(noise.mode, true);
  }, 400);
}

// MARK: Sound

function hearEqualizer(heard) {
  preset = heard.preset;
  if (heard.curve && String(heard.curve) !== String(curves[preset])) {
    curves[preset] = heard.curve;
    sunmao.storage.set("curves", curves);
  }
  show();
}

/** Without it the menu works too, only without the equalizer. */
async function readSound(using) {
  try {
    const presets = parsePresets(await using.send(READ.presets)).filter((code) => PRESETS.has(code));
    await using.send(READ.equalizer);
    const upscaling = (await using.send(READ.upscaling))[2] === 1;
    if (link === using && presets.length) sound = { presets, upscaling };
  } catch (error) {
    console.info(`equalizer: ${error.message}`);
  }
  show();
}

const soundEntry = () => ({
  title: sunmao.translate("Equalizer"),
  tiles: sound.presets.map((code) => ({
    title: PRESETS.get(code), checked: code === (expectedPreset ?? preset), curve: curves[code],
    onClick: () => choosePreset(code),
  })),
  switches: [{ title: "DSEE Extreme", checked: sound.upscaling, onClick: switchUpscaling }],
});

function choosePreset(code) {
  expectedPreset = code;
  return change(async (using) => {
    // Always both at once, so that no other command comes in between.
    const [, answer] = await Promise.all([using.send([0x58, 0, code, 0]), using.send(READ.equalizer)]);
    return answer[2] === code;
  }, () => {
    // Another one may have been chosen meanwhile.
    if (expectedPreset === code) expectedPreset = null;
  });
}

function switchUpscaling() {
  const wanted = !sound?.upscaling;
  if (sound) sound.upscaling = wanted;
  return change(async (using) => {
    const [, answer] = await Promise.all([using.send([0xe8, 1, +wanted]), using.send(READ.upscaling)]);
    if (sound) sound.upscaling = answer[2] === 1;
    return answer[2] === +wanted;
  });
}

async function change(send, finish = () => {}) {
  let problem = null;
  try {
    if (!link) throw new Error("the headphones are not connected");
    if (!(await send(link))) problem = sunmao.translate("The headphones did not change");
  } catch (error) {
    console.warn(error.message);
    problem = sunmao.translate("The headphones did not answer");
  }
  finish();
  if (problem) sunmao.ui.hud(problem, { symbol: "headphones" });
  // The menu shows the new value already, which may not be true.
  show();
}

// MARK: Connection

function playHere() {
  if (!device) return;
  sunmao.bluetooth.connect(device.id).catch((error) => {
    console.warn(error.message);
    sunmao.ui.hud(sunmao.translate("The headphones did not answer"), { symbol: "headphones" });
  });
}

function disconnect() {
  if (!device) return;
  // Lets go of the controls first, so that the phone can have them.
  leave();
  sunmao.bluetooth.disconnect(device.id).catch((error) => {
    console.warn(error.message);
    retry();
  });
}

// MARK: The menu

/** From the headphones, or else what macOS knows. */
const batteryNow = () => battery ?? (device?.battery ? { percent: device.battery, charging: false } : null);

function batterySymbol({ percent, charging }) {
  if (charging) return "battery.100percent.bolt";
  return `battery.${[0, 25, 50, 75, 100].find((step) => percent <= step + 12)}percent`;
}

const trouble = () =>
  isOtherModel ? sunmao.translate("Only the WH-1000XM6 can be controlled")
  : attempts > 2 ? sunmao.translate("Close Sound Connect on your phone to control them here")
  : sunmao.translate("Connecting…");

function show() {
  if (!device?.connected) {
    item?.remove();
    item = null;
    return;
  }
  const charge = batteryNow();
  /** @type {MenuEntry[]} */
  const menu = [{
    title: device.name, detail: charge ? `${charge.percent}%` : "",
    detailSymbol: charge ? batterySymbol(charge) : undefined,
  }];
  const actions = [{ title: sunmao.translate("Disconnect"), onClick: disconnect }];
  if (!device.output) {
    actions.unshift({ title: sunmao.translate("Play Sound Here"), onClick: playHere });
  }
  if (link && noise) {
    menu.push({
      choices: MODES.map(({ id, short, symbol }) => ({
        title: short, symbol, checked: noise.mode === id, onClick: () => setMode(id, true),
      })),
    });
    if (sound) menu.push({ separator: true }, soundEntry());
  } else {
    menu.push({ title: trouble() });
  }
  menu.push({ separator: true }, ...actions);
  if (item) item.update({ menu });
  else item = sunmao.ui.statusItem({ symbol: "headphones", menu });
}

sunmao.settings.bindHotkey("cycle", cycle);
sunmao.settings.onChange("level", applySettings);
sunmao.settings.onChange("voice", applySettings);
sunmao.bluetooth.onChange(look);
setInterval(() => {
  if (link) link.send(READ.battery).catch((error) => console.info(error.message));
  else if (device?.connected) look();
}, BATTERY_INTERVAL);
look();
