/**
 * Los Angeles State Roleplay (LASRP) - Session Bot (single file, Components V2)
 * Requires: discord.js ^14.22.1, dotenv
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env'), override: true });

const fs = require('fs');
const { randomBytes } = require('crypto');
const {
  ActionRowBuilder,
  AuditLogEvent,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  ContainerBuilder,
  GatewayIntentBits,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  ModalBuilder,
  Partials,
  PermissionFlagsBits,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  SlashCommandBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
  ThumbnailBuilder,
} = require('discord.js');

/* ================================================================== */
/* CONFIG                                                              */
/* ================================================================== */

const required = [
  'DISCORD_TOKEN',
  'GUILD_ID',
  'ERLC_SERVER_KEY',
  'SESSION_CHANNEL_ID',
  'SESSION_PING_ROLE_ID',
  'MODERATING_ROLE_ID',
  'ON_BREAK_ROLE_ID',
];
const missing = required.filter((k) => !process.env[k] || !process.env[k].trim());
if (missing.length) {
  console.error(`\nMissing values in .env: ${missing.join(', ')}\n`);
  process.exit(1);
}

const env = (k, d = '') => (process.env[k] ?? d).trim();
const csv = (v) => v.split(',').map((x) => x.trim()).filter(Boolean);

const cfg = {
  token: env('DISCORD_TOKEN'),
  guildId: env('GUILD_ID'),
  // strip any quotes / stray whitespace that sometimes come along when pasting the key
  erlcKey: env('ERLC_SERVER_KEY').replace(/^["']|["']$/g, '').replace(/\s+/g, ''),
  // optional: Global API key of your ER:LC Public Application (sent as the Authorization header)
  erlcAppKey: env('ERLC_APP_KEY').replace(/^["']|["']$/g, '').replace(/\s+/g, ''),
  channelId: env('SESSION_CHANNEL_ID'),
  managerRoleIds: env('SESSION_MANAGER_ROLE_IDS')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  mgmtRoleIds: env('MGMT_ROLE_IDS')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean),
  // Roles allowed to use /erlc-command (comma separated role IDs). Empty = nobody can use it.
  erlcCommandRoleIds: csv(env('ERLC_COMMAND_ROLE_IDS')),
  // one or more role IDs separated by commas; only the digits are kept, so a pasted <@&id>, quotes or spaces still work
  pingRoleIds: [...new Set(env('SESSION_PING_ROLE_ID').match(/\d{17,20}/g) || [])],
  pingRoleId: (env('SESSION_PING_ROLE_ID').match(/\d{17,20}/) || [''])[0],
  moderatingRoleId: env('MODERATING_ROLE_ID'),
  onBreakRoleId: env('ON_BREAK_ROLE_ID'),
  color: parseInt(env('EMBED_COLOR', '#092b6d').replace('#', ''), 16) || 0x092b6d,
  bannerUrl: env('BANNER_URL'),
  footerUrl: env('FOOTER_URL'),
  // Text footer shown at the bottom of infraction / promotion cards and DMs.
  // Set FOOTER_TEXT= (empty) in .env to hide it. Defaults to the server name.
  footerText:
    process.env.FOOTER_TEXT !== undefined ? env('FOOTER_TEXT') : env('SERVER_NAME', 'Los Angeles State Roleplay'),
  serverName: env('SERVER_NAME', 'Los Angeles State Roleplay'),
  serverOwner: env('SERVER_OWNER'),
  serverCode: env('SERVER_CODE'),
  intervalMs: Math.max(10, parseInt(env('UPDATE_INTERVAL_SECONDS', '30'), 10) || 30) * 1000,
  voteThreshold: Math.max(1, parseInt(env('VOTE_THRESHOLD', '10'), 10) || 10),
  infractionChannelId: env('INFRACTION_CHANNEL_ID'),
  promotionChannelId: env('PROMOTION_CHANNEL_ID'),
  infractionBannerUrl: env('INFRACTION_BANNER_URL'),
  promotionBannerUrl: env('PROMOTION_BANNER_URL'),
  // Image strip at the bottom of infraction / promotion cards. Falls back to FOOTER_URL.
  infractionFooterUrl: env('INFRACTION_FOOTER_URL') || env('FOOTER_URL'),
  promotionFooterUrl: env('PROMOTION_FOOTER_URL') || env('FOOTER_URL'),
  proofMinutes: Math.max(1, parseInt(env('PROOF_DEADLINE_MINUTES', '60'), 10) || 60),
  dmEnabled: env('DM_ON_ISSUE', 'true').toLowerCase() !== 'false',

  // ---- verification (the only setting: where /background-check gets logged, optional) ----
  bgLogChannelId: env('BGCHECK_LOG_CHANNEL_ID'),

  // ---- in-game logs (leave a channel ID blank to turn that log off) ----
  commandLogChannelId: env('COMMAND_LOG_CHANNEL_ID'),
  kickBanLogChannelId: env('KICKBAN_LOG_CHANNEL_ID'),
  killLogChannelId: env('KILL_LOG_CHANNEL_ID'),
  joinLeaveLogChannelId: env('JOINLEAVE_LOG_CHANNEL_ID'),
  logPollMs: Math.max(2, parseInt(env('LOG_POLL_SECONDS', '5'), 10) || 5) * 1000,

};

// Shows which ER:LC key the bot actually loaded (first/last 4 characters only)
console.log(
  `[config] ERLC key loaded: ${cfg.erlcKey.slice(0, 4)}...${cfg.erlcKey.slice(-4)} (length ${cfg.erlcKey.length})`,
);
console.log(`[config] ER:LC public application key: ${cfg.erlcAppKey ? 'set' : 'not set'}`);

/* ================================================================== */
/* STATE (saved to data/state.json so it survives restarts)            */
/* ================================================================== */

// session: { channelId, messageId, status: 'online'|'low'|'full'|'offline', startedAt }
// vote:    { channelId, messageId, needed, voters: [userId], open }
// Saved on a Railway Volume when one is attached (survives redeploys), otherwise in ./data
const DATA_DIR = process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
console.log(`[config] data is saved in ${STATE_FILE}${process.env.RAILWAY_VOLUME_MOUNT_PATH ? ' (Railway Volume)' : ' (NOT on a volume: wiped on redeploy)'}`);
const state = {
  session: null,
  vote: null,
  cases: [],
  logs: { seeded: false, seen: [] },
  verify: { links: {}, pending: {}, roles: {} },
};

function loadState() {
  try {
    Object.assign(state, JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')));
  } catch {
    /* first run */
  }
}

function save() {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

/* ================================================================== */
/* ER:LC API                                                           */
/* ================================================================== */

const ERLC_BASE = 'https://api.erlc.gg/v2';

// server-key always; Authorization only when ERLC_APP_KEY is set (Public Application)
const erlcHeaders = (extra = {}) => ({
  'server-key': cfg.erlcKey,
  ...(cfg.erlcAppKey ? { Authorization: cfg.erlcAppKey } : {}),
  ...extra,
});
const ownerCache = new Map();

// GET https://api.erlc.gg/v2/server?<Include flags>
async function erlcGet(query = '') {
  const res = await fetch(`${ERLC_BASE}/server${query}`, {
    headers: erlcHeaders(),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const raw = await res.text().catch(() => '');
    let body = {};
    try {
      body = JSON.parse(raw);
    } catch {
      /* not json */
    }
    const err = new Error(`ER:LC responded ${res.status}${body.code ? ` (code ${body.code})` : ''} ${raw.slice(0, 400)}`);
    err.status = res.status;
    err.code = body.code;
    throw err;
  }
  return res.json();
}

// POST https://api.erlc.gg/v2/server/command  -> runs a command in the private server
async function erlcCommand(command) {
  const res = await fetch(`${ERLC_BASE}/server/command`, {
    method: 'POST',
    headers: erlcHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ command }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const raw = await res.text().catch(() => '');
    let body = {};
    try {
      body = JSON.parse(raw);
    } catch {
      /* not json */
    }
    const err = new Error(`ER:LC responded ${res.status}${body.code ? ` (code ${body.code})` : ''} ${raw.slice(0, 400)}`);
    err.status = res.status;
    err.code = body.code;
    throw err;
  }
  return true;
}

// Short, human-friendly reason for failed API calls
function erlcHint(err) {
  const detail = err?.code ? ` (ER:LC code ${err.code})` : '';
  if (err?.code === 2002 || err?.code === 2001 || err?.code === 2000) {
    return `The ER:LC server key was rejected${detail}. Copy a fresh key in-game and update ERLC_SERVER_KEY.`;
  }
  if (err?.status === 403) {
    return `ER:LC refused the request${detail}. Check the bot console for the full response.`;
  }
  if (err?.status === 429 || err?.code === 4001) return 'ER:LC rate limit reached. Try again in a few seconds.';
  if (err?.code === 3002 || err?.status === 422) return 'The server looks offline or empty right now.';
  return `I could not reach the ER:LC API${detail}. Check the bot console for details.`;
}

async function robloxName(userId) {
  if (ownerCache.has(userId)) return ownerCache.get(userId);
  try {
    const res = await fetch(`https://users.roblox.com/v1/users/${userId}`, {
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) throw new Error(res.status);
    const { name } = await res.json();
    ownerCache.set(userId, name);
    return name;
  } catch {
    return String(userId);
  }
}

// Panel data: name, owner, code, players, queue
async function getServerStatus() {
  const server = await erlcGet('?Queue=true');
  return {
    name: server.Name || cfg.serverName,
    owner: cfg.serverOwner || (await robloxName(server.OwnerId)),
    code: cfg.serverCode || server.JoinKey || 'N/A',
    players: Number(server.CurrentPlayers) || 0,
    maxPlayers: Number(server.MaxPlayers) || 0,
    queue: Array.isArray(server.Queue) ? server.Queue.length : 0,
  };
}

/* ---------------- players + staff (ONE request, cached 10s) ---------------- */

let fullCache = { at: 0, data: null };

function parsePl(v) {
  const [name, id] = String(v ?? '').split(':');
  return { name: name || 'Unknown', id: Number(id) || null };
}

// ONE request gives players, staff and all the logs. Cached so commands + the log watcher share it.
async function getFull(maxAgeMs = 10_000) {
  if (fullCache.data && Date.now() - fullCache.at < maxAgeMs) return fullCache.data;

  const raw = await erlcGet('?Players=true&Staff=true&JoinLogs=true&KillLogs=true&CommandLogs=true');
  const ids = (v) => {
    if (!v) return new Set();
    if (Array.isArray(v)) return new Set(v.map(String));
    return new Set(Object.keys(v));
  };

  const players = (Array.isArray(raw.Players) ? raw.Players : []).map((p) => {
    const [name, id] = String(p.Player).split(':');
    const loc = p.Location;
    const pos =
      loc && Number.isFinite(Number(loc.LocationX)) && Number.isFinite(Number(loc.LocationZ))
        ? { x: Number(loc.LocationX), z: Number(loc.LocationZ) }
        : null;
    return {
      name,
      id: Number(id) || null,
      permission: p.Permission || 'Normal',
      team: p.Team || 'Unknown',
      callsign: p.Callsign || null,
      pos,
    };
  });

  const staff = {
    ownerId: String(raw.OwnerId ?? ''),
    coOwners: ids(raw.CoOwnerIds),
    admins: ids(raw.Staff?.Admins),
    mods: ids(raw.Staff?.Mods),
    helpers: ids(raw.Staff?.Helpers),
  };

  const arr = (v) => (Array.isArray(v) ? v : []);
  const logs = {
    join: arr(raw.JoinLogs).map((e) => ({ join: !!e.Join, ts: Number(e.Timestamp) || 0, player: parsePl(e.Player) })),
    kill: arr(raw.KillLogs).map((e) => ({
      ts: Number(e.Timestamp) || 0,
      killer: parsePl(e.Killer),
      killed: parsePl(e.Killed),
    })),
    command: arr(raw.CommandLogs).map((e) => ({
      ts: Number(e.Timestamp) || 0,
      player: parsePl(e.Player),
      command: String(e.Command ?? ''),
    })),
  };

  fullCache = { at: Date.now(), data: { players, staff, logs } };
  return fullCache.data;
}

const getPlayers = async () => (await getFull()).players;

function rankFor(userId, inGame, staff) {
  const id = String(userId);
  const perm = inGame?.permission;
  if (staff?.ownerId === id || perm === 'Server Owner') return 'Server Owner';
  if (staff?.coOwners.has(id) || perm === 'Server Co-Owner') return 'Server Co-Owner';
  if (staff?.admins.has(id) || perm === 'Server Administrator') return 'Server Administrator';
  if (staff?.mods.has(id) || perm === 'Server Moderator') return 'Server Moderator';
  if (staff?.helpers.has(id) || perm === 'Server Helper') return 'Server Helper';
  return 'Member';
}

const RANK_BADGE = {
  'Server Owner': ' · Owner',
  'Server Co-Owner': ' · Co-Owner',
  'Server Administrator': ' · Administrator',
  'Server Moderator': ' · Moderator',
  'Server Helper': ' · Helper',
};

/* ---------------- Roblox lookups ---------------- */

async function robloxLookup(username) {
  const res = await fetch('https://users.roblox.com/v1/usernames/users', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ usernames: [username], excludeBannedUsers: false }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`Roblox lookup ${res.status}`);
  const { data } = await res.json();
  const u = data?.[0];
  return u ? { id: u.id, name: u.name, displayName: u.displayName } : null;
}

async function robloxAvatar(userId) {
  try {
    const res = await fetch(
      `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${userId}&size=420x420&format=Png&isCircular=false`,
      { signal: AbortSignal.timeout(8_000) },
    );
    const { data } = await res.json();
    return data?.[0]?.imageUrl || null;
  } catch {
    return null;
  }
}

/* ================================================================== */
/* UI  (everything is Components V2)                                   */
/* ================================================================== */

const STATUS = {
  online: { label: 'Online', style: ButtonStyle.Success },
  low: { label: 'Low', style: ButtonStyle.Primary },
  full: { label: 'Full', style: ButtonStyle.Danger },
  offline: { label: 'Offline', style: ButtonStyle.Secondary },
};

const divider = (big = false) =>
  new SeparatorBuilder()
    .setDivider(true)
    .setSpacing(big ? SeparatorSpacingSize.Large : SeparatorSpacingSize.Small);
const text = (c) => new TextDisplayBuilder().setContent(c);
const gallery = (url) =>
  new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(url));

// container with the banner on top
function shell(color = cfg.color, banner = cfg.bannerUrl) {
  const c = new ContainerBuilder().setAccentColor(color);
  if (banner) c.addMediaGalleryComponents(gallery(banner)).addSeparatorComponents(divider());
  return c;
}

// adds the footer strip at the bottom
function withFooter(c) {
  if (cfg.footerUrl) c.addSeparatorComponents(divider()).addMediaGalleryComponents(gallery(cfg.footerUrl));
  return c;
}

const pingText = () => text(`<@&${cfg.pingRoleId}>`);

// The role ping is its own normal message. Pings inside the panel were lost when the 30s refresh edited it.
// Returns '' when the ping went out, otherwise a short explanation for the staff member.
async function sendPing(channel) {
  const ids = cfg.pingRoleIds;
  if (!ids.length) {
    return ` I could not ping: SESSION_PING_ROLE_ID in .env has no role ID (it is "${env('SESSION_PING_ROLE_ID')}"). Right-click the role -> Copy Role ID.`;
  }

  const guild = channel.guild;
  const problems = [];
  const roles = [];
  for (const id of ids) {
    const role = guild.roles.cache.get(id) || (await guild.roles.fetch(id).catch(() => null));
    if (role) roles.push(role);
    else problems.push(`no role with ID \`${id}\` exists in this server (check SESSION_PING_ROLE_ID in .env).`);
  }
  if (!roles.length) return ` I could not ping: ${problems.join(' ')}`;

  // a role that is not "mentionable" only notifies people if the bot has Mention Everyone in this channel
  const canEveryone = channel.permissionsFor(guild.members.me)?.has(PermissionFlagsBits.MentionEveryone);

  try {
    await channel.send({
      content: roles.map((r) => `<@&${r.id}>`).join(' '),
      allowedMentions: { roles: roles.map((r) => r.id) },
    });
  } catch (err) {
    console.error('[ping]', err.code, err.message);
    return ` I could not send the role ping: ${err.message}`;
  }

  const silent = roles.filter((r) => !r.mentionable && !canEveryone);
  if (silent.length) {
    problems.push(
      `${silent.map((r) => r.name).join(', ')} did not get notified: not mentionable and I do not have Mention Everyone in ${channel}. Turn on "Allow anyone to @mention this role" in the role settings, or give my role Mention @everyone.`,
    );
  }
  return problems.length ? ` ${problems.join(' ')}` : '';
}

/* ---------------- live session panel ---------------- */

function buildPanel({ status, data, moderating, onBreak, updatedAt, apiOk }) {
  const s = STATUS[status] || STATUS.online;
  const offline = status === 'offline';
  const dash = '—';

  const name = data?.name ?? cfg.serverName;
  const owner = data?.owner ?? (cfg.serverOwner || dash);
  const code = data?.code ?? (cfg.serverCode || dash);
  const players = offline || !data ? dash : `${data.players}/${data.maxPlayers}`;
  const queue = offline || !data ? dash : data.queue;

  const info = [
    '> Our sessions are managed by our **Session Managers** and commence whenever our team is available.',
    `> **Status:** ${s.label}`,
    `> **Last Updated:** <t:${updatedAt}:R>`,
  ];
  if (!apiOk && !offline) info.push('> Live server data is currently unavailable.');

  const details = [
    `> **Server Name:** \`${name}\``,
    `> **Server Owner:** \`${owner}\``,
    `> **Server Code:** \`${code}\``,
    '',
    `> **In-game Players:** \`${players}\``,
    `> **In-Queue Players:** \`${queue}\``,
    `> **Currently Moderating:** \`${offline ? dash : moderating}\``,
    `> **Currently on Break:** \`${offline ? dash : onBreak}\``,
  ];

  const container = shell()
    .addTextDisplayComponents(text(info.join('\n')))
    .addTextDisplayComponents(text(details.join('\n')));

  if (!offline && code && code !== dash && code !== 'N/A') {
    container.addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setLabel('Join Server')
          .setStyle(ButtonStyle.Link)
          .setURL(`https://policeroleplay.community/join?code=${encodeURIComponent(code)}`),
      ),
    );
  }

  return withFooter(container);
}

/* ---------------- vote ---------------- */

function voteRow(vote, closed = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('session_vote')
      .setLabel(`Vote (${vote.voters.length})`)
      .setStyle(ButtonStyle.Primary)
      .setDisabled(closed),
  );
}

// returns the full components array for a vote message
function buildVote(vote, closed = false) {
  const count = vote.voters.length;
  const reached = count >= vote.needed;

  const desc = closed
    ? '> This vote has closed.'
    : `> A session vote has been opened! Press **Vote** below if you would like to play.\n> We need **${vote.needed}** votes to start a session.`;

  const container = shell(closed ? 0x2b2d31 : cfg.color)
    .addTextDisplayComponents(text(`## ${cfg.serverName} | Session Vote\n${desc}`))
    .addTextDisplayComponents(
      text(`> **Votes:** \`${count}/${vote.needed}\`${reached && !closed ? '  (threshold reached)' : ''}`),
    )
    .addSeparatorComponents(divider())
    .addActionRowComponents(voteRow(vote, closed));

  withFooter(container);
  return [container];
}

/* ---------------- announcements ---------------- */

function buildAnnounce(kind, data, ping = false) {
  const code = data?.code && data.code !== 'N/A' ? data.code : cfg.serverCode;
  const players = data ? `${data.players}/${data.maxPlayers}` : null;

  const map = {
    low: {
      color: 0xf1c40f,
      title: 'Session Low',
      desc: 'We are running low on players! Hop in and help us fill the server.',
    },
    full: {
      color: 0xe74c3c,
      title: 'Session Full',
      desc: 'The server is currently full. Join the queue — spots open up regularly!',
    },
    shutdown: {
      color: 0x2b2d31,
      title: 'Session Shutdown',
      desc: `The session has ended. Thank you to everyone who joined **${cfg.serverName}**! See you next time.`,
    },
  }[kind];

  const container = shell(map.color).addTextDisplayComponents(
    text(`## ${map.title}\n> ${map.desc}`),
  );

  if (kind !== 'shutdown') {
    const lines = [];
    if (code) lines.push(`> **Server Code:** \`${code}\``);
    if (players) lines.push(`> **Players:** \`${players}\``);
    if (lines.length) container.addTextDisplayComponents(text(lines.join('\n')));
  }

  withFooter(container);
  return [container];
}

/* ---------------- /ingame-players ---------------- */

function buildPlayersView(players) {
  const container = shell().addTextDisplayComponents(
    text(
      `## ${cfg.serverName} | In-game Players\n` +
        `> **Total Players:** \`${players.length}\``,
    ),
  );

  if (!players.length) {
    container.addSeparatorComponents(divider(false));
    container.addTextDisplayComponents(text('> There are no players in the server right now.'));
    return withFooter(container);
  }

  const byTeam = new Map();
  for (const p of players) {
    if (!byTeam.has(p.team)) byTeam.set(p.team, []);
    byTeam.get(p.team).push(p);
  }
  const teams = [...byTeam.entries()].sort((a, b) => b[1].length - a[1].length);

  let budget = 3000; // Discord caps total text in a V2 message, so stay under it
  let shownTeams = 0;

  for (const [team, list] of teams.slice(0, 8)) {
    if (budget < 150) break;
    list.sort((a, b) => a.name.localeCompare(b.name));

    const header = `### ${team} (${list.length})\n`;
    const cap = Math.min(1200, budget - header.length - 40);
    let body = '';
    let shown = 0;
    for (const p of list) {
      const line = `\`${p.name}\`${RANK_BADGE[p.permission] ?? ''}\n`;
      if (body.length + line.length > cap) break;
      body += line;
      shown++;
    }
    if (shown < list.length) body += `*…and ${list.length - shown} more*`;

    const content = header + body;
    budget -= content.length;
    shownTeams++;

    container.addSeparatorComponents(divider(false));
    container.addTextDisplayComponents(text(content));
  }

  if (shownTeams < teams.length) {
    container.addTextDisplayComponents(text(`-# …and ${teams.length - shownTeams} more team(s) not shown`));
  }

  return withFooter(container);
}

/* ---------------- /player-view ---------------- */

function buildPlayerView({ user, avatar, players, inGame, rank, note }) {
  const head = text(`## [${user.displayName} (@${user.name})](https://www.roblox.com/users/${user.id}/profile)`);
  const ids = text(
    `> **Roblox Username:** \`${user.name}\`\n` +
      `> **Display Name:** \`${user.displayName}\`\n` +
      `> **User ID:** \`${user.id}\``,
  );
  const status = text(
    `> **In Game:** ${players === null ? 'Unknown (API unreachable)' : inGame ? 'Yes' : 'No'}\n` +
      `> **Team:** ${inGame ? `\`${inGame.team}\`${inGame.callsign ? ` · ${inGame.callsign}` : ''}` : '—'}\n` +
      `> **Server Rank:** \`${rank}\``,
  );

  const container = shell();
  if (avatar) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(head, ids, status)
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(avatar)),
    );
  } else {
    container.addTextDisplayComponents(head, ids, status);
  }

  if (note) container.addTextDisplayComponents(text(`-# ${note}`));

  return withFooter(container);
}

/* ---------------- infractions & promotions (UI) ---------------- */

const INFRACTION_TYPES = ['Notice', 'Warning', 'Strike', 'Suspension', 'Demotion', 'Termination'];

const oneLine = (str, max = 500) =>
  String(str ?? '')
    .replace(/\s*\n\s*/g, ' ')
    .trim()
    .slice(0, max) || 'N/A';

const unix = (ms) => Math.floor(ms / 1000);

// small notice card (used inside proof threads and revoke DMs)
function note(title, body, color = cfg.color) {
  return shell(color, '').addTextDisplayComponents(text(`## ${title}\n> ${body}`));
}

function avatarSection(container, avatar, ...texts) {
  if (avatar) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(...texts)
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(avatar)),
    );
  } else {
    container.addTextDisplayComponents(...texts);
  }
}

// "**Label:**\nvalue" blocks separated by a blank line (same layout as the reference)
const fieldBlock = (pairs) => pairs.map(([label, value]) => `**${label}:**\n${value}`).join('\n\n');

// text footer, editable with FOOTER_TEXT in .env
const footerLine = (ms) =>
  text(`-# ${cfg.footerText ? `${cfg.footerText} • ` : ''}<t:${unix(ms)}:f>`);

// image strip + text footer at the bottom of case cards / DMs
function caseFooter(container, kind, ms) {
  const url = kind === 'infraction' ? cfg.infractionFooterUrl : cfg.promotionFooterUrl;
  container.addSeparatorComponents(divider());
  if (url) container.addMediaGalleryComponents(gallery(url));
  return container.addTextDisplayComponents(footerLine(ms));
}

// rank as a role mention when we have the role id, plain text for older cases
const rankMention = (id, name) => (id ? `<@&${id}>` : name || 'N/A');

const caseUrl = (c, guildId) => `https://discord.com/channels/${guildId}/${c.channelId}/${c.messageId}`;

// full message (components array) for one infraction / promotion
function buildCaseMessage(c) {
  const infraction = c.kind === 'infraction';
  const revoked = c.status === 'revoked';
  const color = revoked ? 0x2b2d31 : infraction ? 0xc0392b : cfg.color;

  const intro = infraction
    ? `The High-Ranking Staff Team has issued a staff infraction.${revoked ? ' **[REVOKED]**' : ''}`
    : `The High-Ranking Staff Team has issued a promotion, congratulations!${revoked ? ' **[REVOKED]**' : ''}`;

  const fields = [
    ['High Rank Member', `<@${c.issuerId}>`],
    ['Staff Member', `<@${c.userId}>`],
  ];
  if (infraction) {
    fields.push(['Type', c.type]);
  } else {
    if (c.oldRankId || c.oldRank) fields.push(['Previous Rank', rankMention(c.oldRankId, c.oldRank)]);
    fields.push(['New Rank', rankMention(c.newRankId, c.newRank)]);
  }
  fields.push(['Reason', c.reason]);
  if (infraction) fields.push(['Appealable', c.appealable ? 'Yes' : 'No']);
  fields.push(['Notes', c.notes || 'N/A']);

  const meta = [`**Case ID:** \`${c.id}\` · **Status:** ${revoked ? 'Revoked' : 'Active'}`];
  if (infraction && c.proof) {
    const proof = {
      pending: `Pending, due <t:${unix(c.proofDue)}:R>`,
      provided: 'Provided',
      missing: 'Not provided',
    }[c.proof];
    if (proof) meta.push(`**Proof:** ${proof}`);
  }
  if (revoked) {
    meta.push(
      `**Revoked By:** ${c.revokedBy === 'system' ? 'System (automatic)' : `<@${c.revokedBy}>`}`,
      `**Revoke Reason:** ${c.revokeReason}`,
    );
  }

  const container = shell(color, infraction ? cfg.infractionBannerUrl : cfg.promotionBannerUrl)
    .addTextDisplayComponents(text(intro))
    .addSeparatorComponents(divider(true))
    .addTextDisplayComponents(text(fieldBlock(fields)))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(meta.join('\n')))
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`case_revoke:${c.id}`)
          .setLabel(revoked ? 'Revoked' : 'Revoke')
          .setStyle(revoked ? ButtonStyle.Secondary : ButtonStyle.Danger)
          .setDisabled(revoked),
      ),
    )
    ;

  caseFooter(container, c.kind, c.createdAt);

  return [text(`<@${c.userId}>`), container];
}

// DM sent to the member when they are infracted / promoted
function buildCaseDm(c, guildName, url) {
  const infraction = c.kind === 'infraction';
  const intro = infraction
    ? `You have received a staff infraction in **${guildName}**.`
    : `Congratulations! You have been promoted in **${guildName}**.`;

  const fields = [];
  if (infraction) {
    fields.push(['Type', c.type]);
  } else {
    if (c.oldRank) fields.push(['Previous Rank', `**${c.oldRank}**`]);
    fields.push(['New Rank', `**${c.newRank}**`]);
  }
  fields.push(['Reason', c.reason]);
  if (infraction) fields.push(['Appealable', c.appealable ? 'Yes' : 'No']);
  fields.push(['Notes', c.notes || 'N/A'], ['Issued By', c.issuerName || 'High-Ranking Staff Team']);

  const container = shell(infraction ? 0xc0392b : cfg.color, infraction ? cfg.infractionBannerUrl : cfg.promotionBannerUrl)
    .addTextDisplayComponents(text(`## ${infraction ? 'Staff Infraction' : 'You have been promoted'}\n${intro}`))
    .addSeparatorComponents(divider(true))
    .addTextDisplayComponents(text(fieldBlock(fields)))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(`-# Case ID: ${c.id}`));

  if (url) {
    container.addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel('View Case').setStyle(ButtonStyle.Link).setURL(url),
      ),
    );
  }
  caseFooter(container, c.kind, c.createdAt);
  return [container];
}

// history card for /infraction history and /promotion history
function buildHistory(kind, target, list, guildId) {
  const label = kind === 'infraction' ? 'Infraction' : 'Promotion';
  const active = list.filter((x) => x.status === 'active').length;

  const container = shell(cfg.color, '');
  avatarSection(
    container,
    target.displayAvatarURL({ extension: 'png', size: 256 }),
    text(`## ${label} History`),
    text(
      `> **Member:** <@${target.id}>\n` +
        `> **Total:** \`${list.length}\` · **Active:** \`${active}\` · **Revoked:** \`${list.length - active}\``,
    ),
  );
  container.addSeparatorComponents(divider());

  if (!list.length) {
    container.addTextDisplayComponents(text(`> No ${label.toLowerCase()} records found for this member.`));
    return container;
  }

  const shown = list.slice(0, 10);
  const entries = shown.map((c) => {
    const what = kind === 'infraction' ? c.type : rankMention(c.newRankId, c.newRank);
    const reason = c.reason.length > 90 ? `${c.reason.slice(0, 87)}...` : c.reason;
    return `**[${c.id}](${caseUrl(c, guildId)})** · ${what} · ${c.status === 'active' ? 'Active' : 'Revoked'} · <t:${unix(c.createdAt)}:d>\n> ${reason}`;
  });
  container.addTextDisplayComponents(text(entries.join('\n')));
  if (list.length > shown.length) {
    container.addTextDisplayComponents(text(`-# Showing the latest ${shown.length} of ${list.length} records`));
  }
  return container;
}

/* ================================================================== */
/* BOT                                                                 */
/* ================================================================== */

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent, // needed to detect proof (links/attachments) in case threads
    GatewayIntentBits.GuildVoiceStates, // voice join/leave logs
    GatewayIntentBits.GuildModeration, // ban / unban logs
    GatewayIntentBits.GuildInvites, // invite tracker
  ],
  partials: [Partials.Message], // lets the event log see deleted / edited messages that were sent before the bot started
});

let lastData = null;
let lastOkAt = Math.floor(Date.now() / 1000);
let apiOk = true;
let refreshing = false;

const EPHEMERAL = MessageFlags.Ephemeral;
const V2 = MessageFlags.IsComponentsV2;
const pingOpts = { roles: [cfg.pingRoleId] };

const commands = [
  new SlashCommandBuilder()
    .setName('session')
    .setDescription('Manage roleplay sessions')
    .addSubcommand((s) =>
      s
        .setName('vote')
        .setDescription('Open a session vote')
        .addIntegerOption((o) =>
          o.setName('votes').setDescription('Votes needed (default from .env)').setMinValue(1).setMaxValue(200),
        ),
    )
    .addSubcommand((s) => s.setName('start').setDescription('Start a session and post the live panel'))
    .addSubcommand((s) => s.setName('low').setDescription('Announce that the session is low on players'))
    .addSubcommand((s) => s.setName('full').setDescription('Announce that the session is full'))
    .addSubcommand((s) => s.setName('shutdown').setDescription('Shut the session down'))
    .toJSON(),
  new SlashCommandBuilder()
    .setName('ingame-players')
    .setDescription('Show everyone currently in the server and their team')
    .toJSON(),
  new SlashCommandBuilder()
    .setName('player-view')
    .setDescription('Look up a player by Roblox username')
    .addStringOption((o) =>
      o.setName('username').setDescription('Roblox username').setRequired(true).setMaxLength(40),
    )
    .toJSON(),
  new SlashCommandBuilder()
    .setName('say')
    .setDescription('Make the bot send a message')
    .addStringOption((o) =>
      o
        .setName('message')
        .setDescription('What to say (use \\n for a new line)')
        .setRequired(true)
        .setMaxLength(2000),
    )
    .addChannelOption((o) =>
      o
        .setName('channel')
        .setDescription('Where to send it (default: this channel)')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
    )
    .toJSON(),
  new SlashCommandBuilder()
    .setName('erlc-command')
    .setDescription('Run a command in the ER:LC server')
    .addStringOption((o) =>
      o
        .setName('command')
        .setDescription('The command to run, e.g. :h Hello everyone')
        .setRequired(true)
        .setMaxLength(300),
    )
    .toJSON(),
  new SlashCommandBuilder()
    .setName('infraction')
    .setDescription('Staff infractions')
    .addSubcommand((s) =>
      s
        .setName('issue')
        .setDescription('Issue a staff infraction (creates a proof thread)')
        .addUserOption((o) => o.setName('member').setDescription('Staff member').setRequired(true))
        .addStringOption((o) =>
          o
            .setName('type')
            .setDescription('Infraction type')
            .setRequired(true)
            .addChoices(...INFRACTION_TYPES.map((t) => ({ name: t, value: t }))),
        )
        .addStringOption((o) => o.setName('reason').setDescription('Reason').setRequired(true).setMaxLength(500))
        .addBooleanOption((o) => o.setName('appealable').setDescription('Can this be appealed? (default: yes)'))
        .addStringOption((o) => o.setName('notes').setDescription('Extra notes').setMaxLength(500)),
    )
    .addSubcommand((s) =>
      s
        .setName('revoke')
        .setDescription('Revoke an infraction')
        .addStringOption((o) => o.setName('case').setDescription('Case ID').setRequired(true).setMaxLength(12))
        .addStringOption((o) => o.setName('reason').setDescription('Why it is being revoked').setRequired(true).setMaxLength(300)),
    )
    .addSubcommand((s) =>
      s
        .setName('history')
        .setDescription('View a staff member\'s infraction history')
        .addUserOption((o) => o.setName('member').setDescription('Staff member').setRequired(true)),
    )
    .toJSON(),
  new SlashCommandBuilder()
    .setName('promotion')
    .setDescription('Staff promotions')
    .addSubcommand((s) =>
      s
        .setName('issue')
        .setDescription('Issue a staff promotion')
        .addUserOption((o) => o.setName('member').setDescription('Staff member').setRequired(true))
        .addRoleOption((o) => o.setName('new_rank').setDescription('New rank (role)').setRequired(true))
        .addStringOption((o) => o.setName('reason').setDescription('Reason').setRequired(true).setMaxLength(500))
        .addRoleOption((o) => o.setName('old_rank').setDescription('Previous rank (role)'))
        .addStringOption((o) => o.setName('notes').setDescription('Extra notes').setMaxLength(500)),
    )
    .addSubcommand((s) =>
      s
        .setName('revoke')
        .setDescription('Revoke a promotion')
        .addStringOption((o) => o.setName('case').setDescription('Case ID').setRequired(true).setMaxLength(12))
        .addStringOption((o) => o.setName('reason').setDescription('Why it is being revoked').setRequired(true).setMaxLength(300)),
    )
    .addSubcommand((s) =>
      s
        .setName('history')
        .setDescription('View a staff member\'s promotion history')
        .addUserOption((o) => o.setName('member').setDescription('Staff member').setRequired(true)),
    )
    .toJSON(),
  new SlashCommandBuilder()
    .setName('verify')
    .setDescription('Link your Roblox account to your Discord account')
    .addStringOption((o) =>
      o.setName('username').setDescription('Your Roblox username').setRequired(true).setMaxLength(40),
    )
    .toJSON(),
  new SlashCommandBuilder()
    .setName('unlink')
    .setDescription('Unlink your Roblox account (management can unlink others)')
    .addUserOption((o) => o.setName('member').setDescription('Member to unlink (management only)'))
    .toJSON(),
  new SlashCommandBuilder()
    .setName('background-check')
    .setDescription("Show a member's Roblox details and the servers they are in")
    .addUserOption((o) => o.setName('member').setDescription('Discord member'))
    .addStringOption((o) => o.setName('username').setDescription('Roblox username').setMaxLength(40))
    .toJSON(),
];

/* ================================================================== */
/* IN-GAME LOGS (command / kick+ban / kill / join+leave)               */
/* ================================================================== */

const clean = (s, max = 200) => String(s ?? '').replace(/`/g, "'").replace(/\s+/g, ' ').trim().slice(0, max);
const pl = (p) => `\`${clean(p.name, 40)}\``;

// one card with many lines (chunked so we never hit Discord's size limits)
async function sendLines(channelId, color, title, lines) {
  if (!channelId || !lines.length) return;
  try {
    const ch = await client.channels.fetch(channelId);
    const chunks = [];
    let cur = '';
    for (const l of lines) {
      if ((cur + l).length > 3200) {
        chunks.push(cur);
        cur = '';
      }
      cur += `${l}\n`;
    }
    if (cur) chunks.push(cur);
    for (const body of chunks.slice(0, 5)) {
      const c = new ContainerBuilder().setAccentColor(color).addTextDisplayComponents(text(`### ${title}\n${body}`));
      await ch.send({ components: [c], flags: V2, allowedMentions: { parse: [] } });
    }
  } catch (err) {
    console.error(`[log:${title}]`, err.message);
  }
}

const KICKBAN = /^:(kick|ban|unban|tempban)\b\s*(.*)$/i;
const KICKBAN_STYLE = {
  kick: { label: 'Kick', color: 0xf39c12 },
  ban: { label: 'Ban', color: 0xc0392b },
  tempban: { label: 'Temporary Ban', color: 0xc0392b },
  unban: { label: 'Unban', color: 0x2ecc71 },
};

async function sendKickBan(entries) {
  if (!cfg.kickBanLogChannelId || !entries.length) return;
  try {
    const ch = await client.channels.fetch(cfg.kickBanLogChannelId);
    for (const e of entries.slice(0, 10)) {
      const m = KICKBAN.exec(e.command.trim());
      const style = KICKBAN_STYLE[m[1].toLowerCase()];
      const [target, ...rest] = m[2].trim().split(/\s+/);
      const reason = rest.join(' ');
      const c = new ContainerBuilder()
        .setAccentColor(style.color)
        .addTextDisplayComponents(
          text(
            `## ${style.label} Log\n` +
              `**Moderator:**\n${pl(e.player)}\n\n` +
              `**Target:**\n\`${clean(target || 'Unknown', 60)}\`\n\n` +
              `**Reason:**\n${reason ? clean(reason, 300) : 'N/A'}\n\n` +
              `**Command:**\n\`${clean(e.command)}\``,
          ),
        )
        .addSeparatorComponents(divider())
        .addTextDisplayComponents(text(`-# ${cfg.footerText ? `${cfg.footerText} • ` : ''}<t:${e.ts}:f>`));
      await ch.send({ components: [c], flags: V2, allowedMentions: { parse: [] } });
    }
  } catch (err) {
    console.error('[log:kickban]', err.message);
  }
}

// set by the ER:LC AUTOMATION section: gets every new in-game join
let onErlcJoins = null;
// set by the ROLEPLAY LOG section: gets every new in-game command (for :log rplog)
let onErlcCommands = null;
// set by the ER:LC AUTOMATION section: sends an in-game command through the spaced-out queue
let erlcRunCmd = null;

async function pollLogs(full) {
  const L = state.logs;
  const seen = new Set(L.seen);
  const fresh = { join: [], kill: [], command: [] };
  const add = (type, key, entry) => {
    if (seen.has(key)) return;
    seen.add(key);
    L.seen.push(key);
    fresh[type].push(entry);
  };

  for (const e of full.logs.join) add('join', `j|${e.ts}|${e.player.name}|${e.join}`, e);
  for (const e of full.logs.kill) add('kill', `k|${e.ts}|${e.killer.name}|${e.killed.name}`, e);
  for (const e of full.logs.command) add('command', `c|${e.ts}|${e.player.name}|${e.command}`, e);
  if (L.seen.length > 2000) L.seen = L.seen.slice(-1500);

  const first = !L.seeded; // very first poll only records what already exists, so old logs are not dumped
  L.seeded = true;
  save();
  if (first) return;

  if (onErlcJoins) {
    try {
      onErlcJoins(fresh.join.filter((e) => e.join));
    } catch (err) {
      console.error('[erlc joins]', err.message);
    }
  }

  const byTs = (a, b) => a.ts - b.ts;
  fresh.join.sort(byTs);
  fresh.kill.sort(byTs);
  fresh.command.sort(byTs);

  if (onErlcCommands) {
    try {
      onErlcCommands(fresh.command);
    } catch (err) {
      console.error('[erlc commands]', err.message);
    }
  }

  await sendLines(
    cfg.commandLogChannelId,
    cfg.color,
    'Command Logs',
    fresh.command.map((e) => `> ${pl(e.player)} ran \`${clean(e.command)}\` · <t:${e.ts}:T>`),
  );
  await sendKickBan(fresh.command.filter((e) => KICKBAN.test(e.command.trim())));
  await sendLines(
    cfg.killLogChannelId,
    0xc0392b,
    'Kill Logs',
    fresh.kill.map((e) => `> ${pl(e.killer)} killed ${pl(e.killed)} · <t:${e.ts}:T>`),
  );
  await sendLines(
    cfg.joinLeaveLogChannelId,
    cfg.color,
    'Join / Leave Logs',
    fresh.join.map((e) => `> ${pl(e.player)} **${e.join ? 'joined' : 'left'}** the server · <t:${e.ts}:T>`),
  );
}

/* ---------------- helpers: durations ---------------- */

function fmtDur(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (s < 60) return plural(s, 'second');
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const parts = [];
  if (h) parts.push(plural(h, 'hour'));
  if (m) parts.push(plural(m, 'minute'));
  return parts.join(' ');
}

/* ---------------- watcher (in-game logs, one API request per tick) ---------------- */

function startLogWatcher() {
  let running = false;
  let lastErr = '';
  let pauseUntil = 0;
  const tick = async () => {
    if (running || Date.now() < pauseUntil) return;
    running = true;
    try {
      let full;
      try {
        full = await getFull(Math.max(1_000, cfg.logPollMs - 1_000));
        lastErr = '';
      } catch (err) {
        if (err.status === 422 || err.code === 3002) {
          full = { players: [], staff: null, logs: { join: [], kill: [], command: [] } }; // server empty
        } else {
          if (err.status === 429 || err.code === 4001) {
            pauseUntil = Date.now() + 15_000; // rate limited: wait 15 seconds, then carry on
            if (lastErr !== 'rate') console.warn('[watcher] ER:LC rate limit hit, pausing 15 seconds. If this keeps happening, raise LOG_POLL_SECONDS.');
            lastErr = 'rate';
            return;
          }
          if (err.message !== lastErr) console.error(`[watcher] ${err.message}`);
          lastErr = err.message;
          return;
        }
      }
      await pollLogs(full);
    } catch (err) {
      console.error('[watcher]', err.message);
    } finally {
      running = false;
    }
  };
  tick();
  setInterval(tick, cfg.logPollMs);
}

/* ---------------- helpers ---------------- */

function isManager(member) {
  if (member.permissions.has(PermissionFlagsBits.Administrator)) return true;
  return cfg.managerRoleIds.some((id) => member.roles.cache.has(id));
}

// /ingame-players, /player-view, /say, infractions, promotions:
// MGMT_ROLE_IDS (falls back to SESSION_MANAGER_ROLE_IDS if blank)
function isMgmt(member) {
  if (member.permissions.has(PermissionFlagsBits.Administrator)) return true;
  const ids = cfg.mgmtRoleIds.length ? cfg.mgmtRoleIds : cfg.managerRoleIds;
  return ids.some((id) => member.roles.cache.has(id));
}

// /erlc-command: ONLY the roles listed in ERLC_COMMAND_ROLE_IDS (no admin bypass, no fallback)
function canRunErlcCommand(member) {
  return cfg.erlcCommandRoleIds.some((id) => member.roles.cache.has(id));
}

function roleCount(guild, roleId) {
  return guild.roles.cache.get(roleId)?.members.size ?? 0;
}

const sessionChannel = () => client.channels.fetch(cfg.channelId);

async function closeVote() {
  const v = state.vote;
  if (!v || !v.open) return;
  v.open = false;
  save();
  try {
    const ch = await client.channels.fetch(v.channelId);
    const msg = await ch.messages.fetch(v.messageId);
    await msg.edit({ components: buildVote(v, true), flags: V2 });
  } catch {
    /* message already deleted */
  }
}

async function fetchData() {
  try {
    lastData = await getServerStatus();
    lastOkAt = Math.floor(Date.now() / 1000);
    apiOk = true;
  } catch (err) {
    apiOk = false;
    console.error(`[ER:LC] ${err.message}`);
  }
}

/* ---------------- live panel refresh ---------------- */

async function refreshPanel({ skipFetch = false } = {}) {
  const s = state.session;
  if (!s?.messageId || refreshing) return;
  refreshing = true;

  try {
    if (s.status !== 'offline' && !skipFetch) await fetchData();

    const guild = await client.guilds.fetch(cfg.guildId);
    const channel = await client.channels.fetch(s.channelId);
    const message = await channel.messages.fetch(s.messageId);

    const panel = buildPanel({
      status: s.status,
      data: lastData,
      moderating: roleCount(guild, cfg.moderatingRoleId),
      onBreak: roleCount(guild, cfg.onBreakRoleId),
      updatedAt: Math.floor(Date.now() / 1000),
      apiOk,
    });

    await message.edit({ components: [panel], flags: V2 });
  } catch (err) {
    if (err.code === 10008 || err.code === 10003) {
      state.session = null; // panel message or channel deleted
      save();
    } else {
      console.error('[panel]', err.message);
    }
  } finally {
    refreshing = false;
  }
}

/* ---------------- /session ---------------- */

async function handleSession(i) {
  if (!isManager(i.member)) {
    return i.reply({ content: 'You do not have permission to manage sessions.', flags: EPHEMERAL });
  }

  const sub = i.options.getSubcommand();
  await i.deferReply({ flags: EPHEMERAL });
  const channel = await sessionChannel();
  const active = state.session && state.session.status !== 'offline';

  if (sub === 'vote') {
    await closeVote();
    const vote = {
      channelId: channel.id,
      messageId: null,
      needed: i.options.getInteger('votes') ?? cfg.voteThreshold,
      voters: [],
      open: true,
    };
    const pingFail = await sendPing(channel);
    const msg = await channel.send({ components: buildVote(vote), flags: V2 });
    vote.messageId = msg.id;
    state.vote = vote;
    save();
    return i.editReply(`Session vote posted in ${channel}.${pingFail}`);
  }

  if (sub === 'start') {
    if (active) return i.editReply('A session is already live. Use `/session shutdown` first.');
    await closeVote();
    await fetchData();

    const pingFail = await sendPing(channel);
    const panelMsg = await channel.send({
      components: [
        buildPanel({
          status: 'online',
          data: lastData,
          moderating: roleCount(i.guild, cfg.moderatingRoleId),
          onBreak: roleCount(i.guild, cfg.onBreakRoleId),
          updatedAt: Math.floor(Date.now() / 1000),
          apiOk,
        }),
      ],
      flags: V2,
    });

    state.session = {
      channelId: channel.id,
      messageId: panelMsg.id,
      status: 'online',
      startedAt: Date.now(),
    };
    save();
    return i.editReply(`Session started. Live panel posted in ${channel}.${pingFail}`);
  }

  if (!active) return i.editReply('There is no live session. Use `/session start` first.');

  if (sub === 'low' || sub === 'full') {
    state.session.status = sub;
    save();
    const pingFail = await sendPing(channel);
    await channel.send({ components: buildAnnounce(sub, lastData, true), flags: V2 });
    await refreshPanel({ skipFetch: true });
    return i.editReply(`Session marked as **${sub}**.${pingFail}`);
  }

  if (sub === 'shutdown') {
    state.session.status = 'offline';
    save();
    await channel.send({ components: buildAnnounce('shutdown'), flags: V2 });
    await refreshPanel({ skipFetch: true });
    return i.editReply('Session shut down.');
  }
}

/* ---------------- /say ---------------- */

async function handleSay(i) {
  if (!isMgmt(i.member)) {
    return i.reply({ content: 'This command is restricted to management.', flags: EPHEMERAL });
  }
  const content = i.options.getString('message', true).replace(/\\n/g, '\n');
  const target = i.options.getChannel('channel') ?? i.channel;

  await i.deferReply({ flags: EPHEMERAL });
  if (!target?.isTextBased()) return i.editReply('I cannot send messages in that channel.');

  const parse = ['users', 'roles'];
  if (i.member.permissions.has(PermissionFlagsBits.MentionEveryone)) parse.push('everyone');

  try {
    await target.send({ content, allowedMentions: { parse } });
  } catch (err) {
    console.error('[say]', err.message);
    return i.editReply('I could not send that. Check my permissions in the channel.');
  }
  return i.editReply(`Message sent in ${target}.`);
}

/* ---------------- /erlc-command ---------------- */

async function handleErlcCommand(i) {
  if (!cfg.erlcCommandRoleIds.length) {
    return i.reply({
      content: 'No roles are set up for this command yet. Add ERLC_COMMAND_ROLE_IDS to the .env.',
      flags: EPHEMERAL,
    });
  }
  if (!canRunErlcCommand(i.member)) {
    return i.reply({ content: 'You do not have permission to run server commands.', flags: EPHEMERAL });
  }

  let command = i.options.getString('command', true).replace(/\s*\n\s*/g, ' ').trim();
  if (!command.startsWith(':')) command = `:${command}`;

  await i.deferReply({ flags: EPHEMERAL });

  try {
    await erlcCommand(command);
  } catch (err) {
    console.error('[erlc-command]', err.message);
    return i.editReply(erlcHint(err));
  }

  console.log(`[erlc-command] ${i.user.tag} (${i.user.id}) ran: ${command}`);
  return i.editReply(`Command sent to the server: \`${clean(command, 300)}\``);
}

/* ---------------- /ingame-players ---------------- */

async function handleIngamePlayers(i) {
  if (!isMgmt(i.member)) {
    return i.reply({ content: 'This command is restricted to management.', flags: EPHEMERAL });
  }
  await i.deferReply();

  let players;
  try {
    players = await getPlayers();
  } catch (err) {
    console.error('[players]', err.message);
    return i.editReply(erlcHint(err));
  }

  return i.editReply({ components: [buildPlayersView(players)], flags: V2 });
}

/* ---------------- /player-view ---------------- */

async function handlePlayerView(i) {
  if (!isMgmt(i.member)) {
    return i.reply({ content: 'This command is restricted to management.', flags: EPHEMERAL });
  }
  const input = i.options.getString('username').trim();
  await i.deferReply();

  let user;
  try {
    user = await robloxLookup(input);
  } catch (err) {
    console.error('[roblox]', err.message);
    return i.editReply('I could not reach Roblox right now. Try again in a moment.');
  }
  if (!user) return i.editReply(`I couldn't find a Roblox user named \`${input}\`.`);

  const [full, avatar] = await Promise.all([
    getFull().catch((err) => {
      console.error('[player-view]', err.message);
      return null;
    }),
    robloxAvatar(user.id),
  ]);
  const players = full ? full.players : null;
  const staff = full ? full.staff : null;

  const inGame = players ? players.find((p) => p.id === user.id) : undefined;
  const rank = rankFor(user.id, inGame, staff);
  const noteText = !inGame && !staff ? 'Staff rank could not be checked while the player is offline.' : null;

  return i.editReply({
    components: [buildPlayerView({ user, avatar, players, inGame, rank, note: noteText })],
    flags: V2,
  });
}

/* ---------------- /infraction & /promotion ---------------- */

function newCaseId() {
  let id;
  do {
    id = randomBytes(3).toString('hex').toUpperCase();
  } while (state.cases.some((c) => c.id === id));
  return id;
}

async function refreshCaseMessage(c) {
  try {
    const ch = await client.channels.fetch(c.channelId);
    const msg = await ch.messages.fetch(c.messageId);
    await msg.edit({ components: buildCaseMessage(c), flags: V2, allowedMentions: { parse: [] } });
  } catch (err) {
    console.error('[case]', err.message);
  }
}

// Best-effort DM. Returns true if delivered, false if the member has DMs closed.
async function dmUser(userId, components) {
  if (!cfg.dmEnabled) return null;
  try {
    const user = await client.users.fetch(userId);
    await user.send({ components, flags: V2, allowedMentions: { parse: [] } });
    return true;
  } catch (err) {
    console.error(`[dm] ${userId}: ${err.message}`);
    return false;
  }
}

async function revokeCase(c, byId, reason, { auto = false } = {}) {
  if (c.status === 'revoked') return false;
  c.status = 'revoked';
  c.revokedBy = byId;
  c.revokedAt = Date.now();
  c.revokeReason = reason;
  if (c.kind === 'infraction' && c.proof === 'pending') c.proof = auto ? 'missing' : null;
  save();

  await refreshCaseMessage(c);

  if (c.threadId) {
    try {
      const thread = await client.channels.fetch(c.threadId);
      await thread.send({
        components: [
          note(
            auto ? 'Case revoked automatically' : 'Case revoked',
            auto ? 'No proof was provided before the deadline.' : `Revoked by <@${byId}>. ${reason}`,
            0x2b2d31,
          ),
        ],
        flags: V2,
        allowedMentions: { parse: [] },
      });
    } catch {
      /* thread deleted */
    }
  }

  // let the member know it was revoked
  await dmUser(c.userId, [
    note(
      `Your ${c.kind} has been revoked`,
      `Case \`${c.id}\` was revoked${auto ? ' automatically' : ''}. ${reason}`,
      0x2b2d31,
    ),
  ]);
  return true;
}

async function issueCase(i, kind) {
  const channelId = kind === 'infraction' ? cfg.infractionChannelId : cfg.promotionChannelId;
  if (!channelId) {
    return i.reply({
      content: `Set ${kind === 'infraction' ? 'INFRACTION_CHANNEL_ID' : 'PROMOTION_CHANNEL_ID'} in the .env first.`,
      flags: EPHEMERAL,
    });
  }
  const target = i.options.getUser('member', true);
  if (target.bot) return i.reply({ content: 'You cannot issue this to a bot.', flags: EPHEMERAL });

  await i.deferReply({ flags: EPHEMERAL });
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased()) {
    return i.editReply('I cannot access the configured channel. Check the channel ID and my permissions.');
  }

  const notes = i.options.getString('notes');
  const c = {
    id: newCaseId(),
    kind,
    userId: target.id,
    issuerId: i.user.id,
    issuerName: i.member?.displayName || i.user.username,
    avatar: target.displayAvatarURL({ extension: 'png', size: 256 }),
    reason: oneLine(i.options.getString('reason', true)),
    notes: notes ? oneLine(notes) : null,
    createdAt: Date.now(),
    status: 'active',
    channelId: channel.id,
    messageId: null,
    threadId: null,
  };

  if (kind === 'infraction') {
    c.type = i.options.getString('type', true);
    c.appealable = i.options.getBoolean('appealable') ?? true;
    c.proof = 'pending';
    c.proofDue = Date.now() + cfg.proofMinutes * 60_000;
  } else {
    const newRole = i.options.getRole('new_rank', true);
    const oldRole = i.options.getRole('old_rank');
    c.newRankId = newRole.id;
    c.newRank = oneLine(newRole.name, 60);
    c.oldRankId = oldRole ? oldRole.id : null;
    c.oldRank = oldRole ? oneLine(oldRole.name, 60) : null;
  }

  const msg = await channel.send({
    components: buildCaseMessage(c),
    flags: V2,
    allowedMentions: { parse: [], users: [target.id] },
  });
  c.messageId = msg.id;
  state.cases.push(c);
  save();

  let extra = '';
  if (kind === 'infraction') {
    try {
      const thread = await msg.startThread({ name: `Proof | ${c.id}`, autoArchiveDuration: 1440 });
      c.threadId = thread.id;
      await thread.send({
        components: [
          text(`<@${i.user.id}>`),
          note(
            `Proof required | Case ${c.id}`,
            `Upload screenshots, a video or a link in this thread as evidence. If no proof is provided <t:${unix(c.proofDue)}:R>, this infraction will be revoked automatically.`,
          ),
        ],
        flags: V2,
        allowedMentions: { parse: [], users: [i.user.id] },
      });
    } catch (err) {
      console.error('[thread]', err.message);
      c.proof = null; // cannot enforce proof without a thread
      extra = ' I could not create the proof thread, so automatic revocation is off for this case. Check my thread permissions.';
      await refreshCaseMessage(c);
    }
    save();
  }

  // DM the member
  const dmResult = await dmUser(target.id, buildCaseDm(c, i.guild.name, caseUrl(c, i.guildId)));
  if (dmResult === true) extra += ' The member was sent a DM.';
  else if (dmResult === false) extra += ' I could not DM the member (their DMs are closed).';

  return i.editReply(`Case \`${c.id}\` issued in ${channel}.${extra}`);
}

async function revokeCommand(i, kind) {
  const id = i.options.getString('case', true).trim().replace('#', '').toUpperCase();
  const c = state.cases.find((x) => x.id === id && x.kind === kind);
  if (!c) return i.reply({ content: `No ${kind} found with case ID \`${id}\`.`, flags: EPHEMERAL });
  if (c.status === 'revoked') return i.reply({ content: `Case \`${id}\` is already revoked.`, flags: EPHEMERAL });

  await i.deferReply({ flags: EPHEMERAL });
  await revokeCase(c, i.user.id, oneLine(i.options.getString('reason', true), 300));
  return i.editReply(`Case \`${id}\` revoked.`);
}

async function historyCommand(i, kind) {
  const target = i.options.getUser('member', true);
  await i.deferReply();
  const list = state.cases
    .filter((c) => c.kind === kind && c.userId === target.id)
    .sort((a, b) => b.createdAt - a.createdAt);
  return i.editReply({ components: [buildHistory(kind, target, list, i.guildId)], flags: V2 });
}

async function handleCase(i, kind) {
  if (!isMgmt(i.member)) {
    return i.reply({ content: 'This command is restricted to management.', flags: EPHEMERAL });
  }
  const sub = i.options.getSubcommand();
  if (sub === 'issue') return issueCase(i, kind);
  if (sub === 'revoke') return revokeCommand(i, kind);
  if (sub === 'history') return historyCommand(i, kind);
}

// Revoke button -> reason popup -> revoke
async function handleCaseRevokeButton(i) {
  if (!isMgmt(i.member)) {
    return i.reply({ content: 'Only management can revoke cases.', flags: EPHEMERAL });
  }
  const id = i.customId.split(':')[1];
  const c = state.cases.find((x) => x.id === id);
  if (!c || c.status === 'revoked') {
    return i.reply({ content: 'This case is already revoked or no longer exists.', flags: EPHEMERAL });
  }
  const modal = new ModalBuilder()
    .setCustomId(`case_revoke_modal:${id}`)
    .setTitle(`Revoke case ${id}`)
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('reason')
          .setLabel('Reason for revoking')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
          .setMinLength(3)
          .setMaxLength(300),
      ),
    );
  return i.showModal(modal);
}

async function handleCaseRevokeModal(i) {
  const id = i.customId.split(':')[1];
  const c = state.cases.find((x) => x.id === id);
  await i.deferReply({ flags: EPHEMERAL });
  if (!c) return i.editReply('That case no longer exists.');
  const ok = await revokeCase(c, i.user.id, oneLine(i.fields.getTextInputValue('reason'), 300));
  return i.editReply(ok ? `Case \`${id}\` revoked.` : 'That case was already revoked.');
}

/* ---------------- proof tracking ---------------- */

// Proof = an attachment or link posted in the case thread by the issuer or management
client.on('messageCreate', async (m) => {
  try {
    if (m.author.bot || !m.guild || !m.channel.isThread()) return;
    const c = state.cases.find(
      (x) => x.threadId === m.channelId && x.kind === 'infraction' && x.status === 'active' && x.proof === 'pending',
    );
    if (!c) return;
    const allowed = m.author.id === c.issuerId || (m.member && isMgmt(m.member));
    if (!allowed) return;
    const hasProof = m.attachments.size > 0 || /https?:\/\/\S+/i.test(m.content || '');
    if (!hasProof) return;

    c.proof = 'provided';
    c.proofBy = m.author.id;
    save();
    await refreshCaseMessage(c);
    await m.channel.send({
      components: [note('Proof received', 'Evidence has been logged. This case will not be revoked automatically.')],
      flags: V2,
    });
  } catch (err) {
    console.error('[proof]', err.message);
  }
});

// Auto-revoke infractions whose proof deadline has passed (checked every 30s, survives restarts)
async function checkProofDeadlines() {
  const now = Date.now();
  for (const c of state.cases) {
    if (c.kind === 'infraction' && c.status === 'active' && c.proof === 'pending' && c.proofDue <= now) {
      await revokeCase(c, 'system', 'No proof was provided before the deadline.', { auto: true }).catch((err) =>
        console.error('[auto-revoke]', err.message),
      );
    }
  }
}

function startProofWatcher() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await checkProofDeadlines();
    } finally {
      running = false;
    }
  };
  tick();
  setInterval(tick, 30_000);
}

/* ================================================================== */
/* VERIFICATION (/verify, /unlink, /background-check)                  */
/* ================================================================== */

const VERIFY_MINUTES = 10;
const links = () => state.verify.links; // discordId -> { robloxId, robloxName, displayName, linkedAt }
const pendingVerify = () => state.verify.pending; // discordId -> { robloxId, robloxName, displayName, code, expires }
const linkByRoblox = (robloxId) => Object.entries(links()).find(([, l]) => l.robloxId === robloxId);

async function rbxJson(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

const robloxProfile = (id) => rbxJson(`https://users.roblox.com/v1/users/${id}`);

const nickFor = (l) => l.robloxName.slice(0, 32);

// Roles are created automatically (named "Verified" / "Unverified") and remembered, so no .env IDs are needed
const vRoles = () => state.verify.roles;

async function ensureVerifyRoles(guild) {
  const r = vRoles();
  try {
    await guild.roles.fetch();
    for (const [key, name] of [
      ['verified', 'Verified'],
      ['unverified', 'Unverified'],
    ]) {
      let role =
        guild.roles.cache.get(r[key]) || guild.roles.cache.find((x) => x.name.toLowerCase() === name.toLowerCase());
      if (!role) {
        role = await guild.roles.create({ name, permissions: [], reason: 'Created by the verification system' });
        console.log(`[verify] created the "${name}" role (${role.id})`);
      }
      r[key] = role.id;
    }
    save();
  } catch (err) {
    console.error('[verify roles setup]', err.message);
  }
}

// Gives the verified role, removes the unverified role and sets the nickname. Returns a warning string ('' if all fine).
async function applyVerified(userId, l) {
  let member;
  try {
    const guild = await client.guilds.fetch(cfg.guildId);
    member = await guild.members.fetch(userId);
  } catch (err) {
    console.error('[verify member]', err.message);
    return 'I could not find you in the server to update your roles and nickname.';
  }

  const problems = [];
  try {
    if (vRoles().verified && !member.roles.cache.has(vRoles().verified)) await member.roles.add(vRoles().verified);
    if (vRoles().unverified && member.roles.cache.has(vRoles().unverified)) await member.roles.remove(vRoles().unverified);
  } catch (err) {
    console.error('[verify roles]', err.message);
    problems.push('I could not update your roles. Check that I have Manage Roles and my role is above the verified role.');
  }
  try {
    const nick = nickFor(l);
    if (member.nickname !== nick) await member.setNickname(nick, 'Roblox verification');
  } catch (err) {
    console.error('[verify nick]', err.message);
    problems.push('I could not change your nickname (I cannot rename the server owner or anyone above my role).');
  }
  return problems.join(' ');
}

// Undo of the above (used by /unlink)
async function removeVerified(userId) {
  try {
    const guild = await client.guilds.fetch(cfg.guildId);
    const member = await guild.members.fetch(userId);
    if (vRoles().verified && member.roles.cache.has(vRoles().verified)) await member.roles.remove(vRoles().verified);
    if (vRoles().unverified && !member.roles.cache.has(vRoles().unverified)) await member.roles.add(vRoles().unverified);
    if (member.nickname) await member.setNickname(null, 'Roblox account unlinked');
  } catch (err) {
    console.error('[unlink member]', err.message);
  }
}

function buildVerifyCard(p) {
  const container = shell(cfg.color, '')
    .addTextDisplayComponents(
      text(
        `## Verify your Roblox account\n` +
          `> Follow these steps to link **${clean(p.robloxName, 40)}** to your Discord account.`,
      ),
    )
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(
      text(
        `**1.** Open your Roblox profile and edit your **About** section.\n` +
          `**2.** Paste this code anywhere in it:\n` +
          `\`\`\`\n${p.code}\n\`\`\`\n` +
          `**3.** Save it, then press **I've added the code** below.\n\n` +
          `-# This code expires <t:${unix(p.expires)}:R>. You can delete it from your profile once you are verified.`,
      ),
    )
    .addSeparatorComponents(divider())
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('verify_check').setLabel("I've added the code").setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setLabel('Open Roblox Profile')
          .setStyle(ButtonStyle.Link)
          .setURL(`https://www.roblox.com/users/${p.robloxId}/profile`),
        new ButtonBuilder().setCustomId('verify_cancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary),
      ),
    );
  return container;
}

async function handleVerify(i) {
  const existing = links()[i.user.id];
  if (existing) {
    return i.reply({
      content: `You are already verified as \`${existing.robloxName}\`. Use \`/unlink\` first if you want to link a different account.`,
      flags: EPHEMERAL,
    });
  }

  const input = i.options.getString('username', true).trim();
  await i.deferReply({ flags: EPHEMERAL });

  let user;
  try {
    user = await robloxLookup(input);
  } catch (err) {
    console.error('[verify roblox]', err.message);
    return i.editReply('I could not reach Roblox right now. Try again in a moment.');
  }
  if (!user) return i.editReply(`I couldn't find a Roblox user named \`${clean(input, 40)}\`.`);

  const taken = linkByRoblox(user.id);
  if (taken && taken[0] !== i.user.id) {
    return i.editReply('That Roblox account is already linked to another Discord account. If it is yours, ask management to unlink it.');
  }

  const pending = {
    robloxId: user.id,
    robloxName: user.name,
    displayName: user.displayName,
    code: `VERIFY-${randomBytes(4).toString('hex').toUpperCase()}`,
    expires: Date.now() + VERIFY_MINUTES * 60_000,
  };
  pendingVerify()[i.user.id] = pending;
  save();

  return i.editReply({ components: [buildVerifyCard(pending)], flags: V2 });
}

async function handleVerifyButton(i) {
  const p = pendingVerify()[i.user.id];

  if (i.customId === 'verify_cancel') {
    delete pendingVerify()[i.user.id];
    save();
    return i.update({
      components: [note('Verification cancelled', 'Run `/verify` again whenever you want to start over.', 0x2b2d31)],
      flags: V2,
    });
  }

  if (!p) {
    return i.reply({ content: 'You have no verification in progress. Run `/verify` to start.', flags: EPHEMERAL });
  }
  if (p.expires < Date.now()) {
    delete pendingVerify()[i.user.id];
    save();
    return i.update({
      components: [note('Code expired', 'Run `/verify` again to get a new code.', 0xed4245)],
      flags: V2,
    });
  }

  await i.deferUpdate();
  const prof = await robloxProfile(p.robloxId);
  if (!prof) {
    return i.followUp({ content: 'I could not reach Roblox right now. Try again in a moment.', flags: EPHEMERAL });
  }
  if (!String(prof.description || '').includes(p.code)) {
    return i.followUp({
      content:
        "I couldn't find the code in that profile's About section. Make sure you saved it, wait a few seconds, then press the button again.",
      flags: EPHEMERAL,
    });
  }

  const taken = linkByRoblox(p.robloxId);
  if (taken && taken[0] !== i.user.id) {
    delete pendingVerify()[i.user.id];
    save();
    return i.editReply({
      components: [note('Already linked', 'That Roblox account was linked to another Discord account in the meantime.', 0xed4245)],
      flags: V2,
    });
  }

  const l = {
    robloxId: p.robloxId,
    robloxName: prof.name,
    displayName: prof.displayName,
    linkedAt: Date.now(),
  };
  links()[i.user.id] = l;
  delete pendingVerify()[i.user.id];
  save();

  const warn = await applyVerified(i.user.id, l);
  console.log(`[verify] ${i.user.tag} (${i.user.id}) linked to Roblox ${l.robloxName} (${l.robloxId})`);
  return i.editReply({
    components: [
      note(
        'You are verified',
        `You are now linked to **${clean(l.robloxName, 40)}**. You can remove the code from your Roblox profile.${warn ? `\n> ${warn}` : ''}`,
        0x2ecc71,
      ),
    ],
    flags: V2,
  });
}

async function handleUnlink(i) {
  const target = i.options.getUser('member');
  let userId = i.user.id;
  if (target && target.id !== i.user.id) {
    if (!isMgmt(i.member)) {
      return i.reply({ content: 'Only management can unlink other members.', flags: EPHEMERAL });
    }
    userId = target.id;
  }
  const self = userId === i.user.id;

  const l = links()[userId];
  if (!l) {
    return i.reply({ content: self ? 'You are not verified.' : 'That member is not verified.', flags: EPHEMERAL });
  }

  await i.deferReply({ flags: EPHEMERAL });
  delete links()[userId];
  delete pendingVerify()[userId];
  save();
  await removeVerified(userId);
  console.log(`[unlink] ${i.user.tag} (${i.user.id}) unlinked ${userId} (Roblox ${l.robloxName})`);
  return i.editReply(
    self
      ? `Your account was unlinked from \`${l.robloxName}\`. Run \`/verify\` to link again.`
      : `<@${userId}> was unlinked from \`${l.robloxName}\`.`,
  );
}

/* ---------------- /background-check ---------------- */

const canBgCheck = (member) => isMgmt(member);

// every server the bot is in that this user is also a member of
async function sharedServers(userId) {
  const out = [];
  for (const g of [...client.guilds.cache.values()].slice(0, 50)) {
    const m = await g.members.fetch(userId).catch(() => null);
    if (m) out.push(g);
  }
  return out;
}

function buildBgCheck(d) {
  const { duser, gm, link, prof, robloxId, avatar, friends, followers, following, groups, history, servers, guildId } = d;
  const blocks = [];

  // ---- Discord ----
  if (duser) {
    blocks.push(
      `### Discord\n` +
        `> **User:** <@${duser.id}> (\`${clean(duser.username, 40)}\`)\n` +
        `> **Account Created:** <t:${unix(duser.createdTimestamp)}:D> (<t:${unix(duser.createdTimestamp)}:R>)\n` +
        `> **In This Server:** ${gm?.joinedTimestamp ? `Yes, joined <t:${unix(gm.joinedTimestamp)}:R>` : 'No'}\n` +
        `> **Verified:** ${link ? `Yes, linked <t:${unix(link.linkedAt)}:R>` : 'No'}`,
    );
  } else {
    blocks.push('### Discord\n> No Discord account is linked to this Roblox account.');
  }

  // ---- Roblox ----
  if (!robloxId) {
    blocks.push('### Roblox\n> This member has not verified a Roblox account.');
  } else if (!prof) {
    blocks.push(`### Roblox\n> **User ID:** \`${robloxId}\`\n> Roblox details could not be loaded right now.`);
  } else {
    const created = Date.parse(prof.created);
    const ageDays = Number.isFinite(created) ? Math.floor((Date.now() - created) / 86_400_000) : null;
    const flags = [];
    if (prof.isBanned) flags.push('Roblox account is banned');
    if (ageDays !== null && ageDays < 30) flags.push(`Account is only ${ageDays} day${ageDays === 1 ? '' : 's'} old`);

    const lines = [
      `### Roblox`,
      `> **Username:** [\`${clean(prof.name, 40)}\`](https://www.roblox.com/users/${prof.id}/profile)`,
      `> **Display Name:** \`${clean(prof.displayName, 40)}\``,
      `> **User ID:** \`${prof.id}\``,
    ];
    if (Number.isFinite(created)) lines.push(`> **Account Created:** <t:${unix(created)}:D> (<t:${unix(created)}:R>)`);
    lines.push(`> **Banned:** ${prof.isBanned ? 'Yes' : 'No'}`);
    lines.push(
      `> **Friends:** \`${friends ?? '?'}\` · **Followers:** \`${followers ?? '?'}\` · **Following:** \`${following ?? '?'}\``,
    );
    if (history?.length) lines.push(`> **Previous Usernames:** ${history.map((n) => `\`${clean(n, 30)}\``).join(', ')}`);
    if (prof.description) lines.push(`> **About:** ${clean(prof.description, 150)}`);
    if (flags.length) lines.push(`> **Flags:** ${flags.join(' · ')}`);
    blocks.push(lines.join('\n'));

    // ---- groups ----
    if (groups) {
      let body = '';
      let shown = 0;
      for (const g of groups) {
        const line = `> \`${clean(g.group?.name, 40)}\` · ${clean(g.role?.name, 30)}\n`;
        if (body.length + line.length > 1200) break;
        body += line;
        shown++;
      }
      if (shown < groups.length) body += `-# …and ${groups.length - shown} more`;
      blocks.push(`### Roblox Groups (${groups.length})\n${body || '> Not in any groups.'}`);
    } else {
      blocks.push('### Roblox Groups\n> Could not be loaded right now.');
    }
  }

  const container = shell(cfg.color, '');
  avatarSection(container, avatar, text('## Background Check'), text(blocks[0]));
  for (const b of blocks.slice(1)) {
    container.addSeparatorComponents(divider());
    container.addTextDisplayComponents(text(b));
  }
  container.addSeparatorComponents(divider()).addTextDisplayComponents(footerLine(Date.now()));
  return container;
}

async function logBgCheck(i, discordId, robloxId) {
  console.log(
    `[background-check] ${i.user.tag} (${i.user.id}) checked discord=${discordId ?? '-'} roblox=${robloxId ?? '-'}`,
  );
  if (!cfg.bgLogChannelId) return;
  try {
    const ch = await client.channels.fetch(cfg.bgLogChannelId);
    const c = new ContainerBuilder()
      .setAccentColor(cfg.color)
      .addTextDisplayComponents(
        text(
          `### Background Check Log\n> <@${i.user.id}> ran a background check on ${
            discordId ? `<@${discordId}>` : 'an unlinked account'
          }${robloxId ? ` (Roblox ID \`${robloxId}\`)` : ''} · <t:${unix(Date.now())}:T>`,
        ),
      );
    await ch.send({ components: [c], flags: V2, allowedMentions: { parse: [] } });
  } catch (err) {
    console.error('[bgcheck log]', err.message);
  }
}

// every server we know the member is in: their verified list + any server this bot shares with them
function mergeServers(link, shared) {
  const map = new Map();
  for (const g of link?.guilds || []) map.set(g.id, { id: g.id, name: g.name, owner: !!g.owner });
  for (const g of shared || []) if (!map.has(g.id)) map.set(g.id, { id: g.id, name: g.name });
  return [...map.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

// the full server list as one or more cards (Discord limits how much text one message can hold)
function serverCards(servers, link, guildId) {
  const footnote = '-# Only servers this bot is also in can be seen.';

  const lines = servers.map(
    (g) => `> ${clean(g.name, 60)}${g.owner ? ' *(owner)*' : ''}${g.id === guildId ? ' *(this server)*' : ''} · \`${g.id}\``,
  );
  const pages = [];
  let cur = '';
  for (const l of lines) {
    if ((cur + l).length > 3200) {
      pages.push(cur);
      cur = '';
    }
    cur += `${l}\n`;
  }
  if (cur) pages.push(cur);
  if (!pages.length) pages.push('> None found.\n');

  return pages.slice(0, 6).map((body, n, arr) =>
    shell(cfg.color, '').addTextDisplayComponents(
      text(
        `### Discord Servers (${servers.length})${arr.length > 1 ? ` · ${n + 1}/${arr.length}` : ''}\n${body}${
          n === arr.length - 1 ? footnote : ''
        }`,
      ),
    ),
  );
}

async function handleBackgroundCheck(i) {
  if (!canBgCheck(i.member)) {
    return i.reply({ content: 'You do not have permission to run background checks.', flags: EPHEMERAL });
  }
  const member = i.options.getUser('member');
  const username = i.options.getString('username')?.trim();
  if (!member && !username) {
    return i.reply({ content: 'Give me either a Discord member or a Roblox username.', flags: EPHEMERAL });
  }

  await i.deferReply({ flags: EPHEMERAL });

  let discordId = null;
  let robloxId = null;
  let link = null;

  if (member) {
    discordId = member.id;
    link = links()[member.id] || null;
    robloxId = link?.robloxId ?? null;
  } else {
    let u;
    try {
      u = await robloxLookup(username);
    } catch (err) {
      console.error('[bgcheck roblox]', err.message);
      return i.editReply('I could not reach Roblox right now. Try again in a moment.');
    }
    if (!u) return i.editReply(`I couldn't find a Roblox user named \`${clean(username, 40)}\`.`);
    robloxId = u.id;
    const hit = linkByRoblox(u.id);
    if (hit) {
      discordId = hit[0];
      link = hit[1];
    }
  }

  const [prof, friends, followers, following, groups, history, avatar, duser, gm, shared] = await Promise.all([
    robloxId ? robloxProfile(robloxId) : null,
    robloxId ? rbxJson(`https://friends.roblox.com/v1/users/${robloxId}/friends/count`) : null,
    robloxId ? rbxJson(`https://friends.roblox.com/v1/users/${robloxId}/followers/count`) : null,
    robloxId ? rbxJson(`https://friends.roblox.com/v1/users/${robloxId}/followings/count`) : null,
    robloxId ? rbxJson(`https://groups.roblox.com/v2/users/${robloxId}/groups/roles`) : null,
    robloxId ? rbxJson(`https://users.roblox.com/v1/users/${robloxId}/username-history?limit=10&sortOrder=Desc`) : null,
    robloxId ? robloxAvatar(robloxId) : null,
    discordId ? client.users.fetch(discordId).catch(() => null) : null,
    discordId ? i.guild.members.fetch(discordId).catch(() => null) : null,
    discordId ? sharedServers(discordId) : null,
  ]);

  await logBgCheck(i, discordId, robloxId);

  await i.editReply({
    components: [
      buildBgCheck({
        duser,
        gm,
        link,
        prof,
        robloxId,
        avatar,
        friends: friends?.count,
        followers: followers?.count,
        following: following?.count,
        groups: Array.isArray(groups?.data) ? groups.data : null,
        history: Array.isArray(history?.data) ? history.data.map((x) => x.name) : null,
      }),
    ],
    flags: V2,
    allowedMentions: { parse: [] },
  });

  // every server they are in, as extra private cards underneath
  if (discordId) {
    for (const card of serverCards(mergeServers(link, shared), link, i.guildId)) {
      await i.followUp({ components: [card], flags: V2 | EPHEMERAL, allowedMentions: { parse: [] } });
    }
  }
}

// New members get the unverified role (or, if they verified before, are re-verified automatically)
client.on('guildMemberAdd', async (m) => {
  try {
    if (m.guild.id !== cfg.guildId || m.user.bot) return;
    if (state.quarantine?.[m.id]) return; // quarantined members are handled by the moderation section
    const l = links()[m.id];
    if (l) {
      await applyVerified(m.id, l);
      return;
    }
    if (vRoles().unverified) await m.roles.add(vRoles().unverified, 'Awaiting verification');
  } catch (err) {
    console.error('[member add]', err.message);
  }
});

/* ---------------- buttons ---------------- */

async function handleVote(i) {
  const v = state.vote;
  if (!v || !v.open || v.messageId !== i.message.id) {
    return i.reply({ content: 'This vote has closed.', flags: EPHEMERAL });
  }
  const idx = v.voters.indexOf(i.user.id);
  if (idx === -1) v.voters.push(i.user.id);
  else v.voters.splice(idx, 1);
  save();
  return i.update({ components: buildVote(v), flags: V2 });
}

/* ---------------- events ---------------- */

client.on('interactionCreate', async (i) => {
  try {
    if (i.isChatInputCommand()) {
      if (i.commandName === 'session') return await handleSession(i);
      if (i.commandName === 'ingame-players') return await handleIngamePlayers(i);
      if (i.commandName === 'player-view') return await handlePlayerView(i);
      if (i.commandName === 'say') return await handleSay(i);
      if (i.commandName === 'erlc-command') return await handleErlcCommand(i);
      if (i.commandName === 'infraction') return await handleCase(i, 'infraction');
      if (i.commandName === 'promotion') return await handleCase(i, 'promotion');
      if (i.commandName === 'verify') return await handleVerify(i);
      if (i.commandName === 'unlink') return await handleUnlink(i);
      if (i.commandName === 'background-check') return await handleBackgroundCheck(i);
    }
    if (i.isButton()) {
      if (i.customId === 'session_vote') return await handleVote(i);
      if (i.customId.startsWith('verify_')) return await handleVerifyButton(i);
      if (i.customId.startsWith('case_revoke:')) return await handleCaseRevokeButton(i);
    }
    if (i.isModalSubmit() && i.customId.startsWith('case_revoke_modal:')) {
      return await handleCaseRevokeModal(i);
    }
  } catch (err) {
    console.error('[interaction]', err);
    const payload = { content: 'Something went wrong. Check the bot console.', flags: EPHEMERAL };
    if (i.deferred || i.replied) i.followUp(payload).catch(() => {});
    else i.reply(payload).catch(() => {});
  }
});

client.once('clientReady', async () => {
  console.log(`Logged in as ${client.user.tag}`);
  console.log(`Running index.js build: ER:LC API v2 (${ERLC_BASE}) | file: ${__filename}`);
  loadState();
  state.verify ||= {};
  state.verify.links ||= {};
  state.verify.pending ||= {};
  state.verify.roles ||= {};

  let guild;
  try {
    guild = await client.guilds.fetch(cfg.guildId);
  } catch (err) {
    console.error(`\nCould not find a server with GUILD_ID=${cfg.guildId} (${err.message}).`);
    const list = [...client.guilds.cache.values()];
    if (list.length) {
      console.error('The bot is currently in these servers, copy the right ID into GUILD_ID:');
      for (const g of list) console.error(`  ${g.name}  ->  ${g.id}`);
    } else {
      console.error('The bot is not in any server yet. Invite it first, then restart.');
    }
    process.exit(1);
  }
  if (!cfg.pingRoleIds.length) {
    console.error(`[ping] SESSION_PING_ROLE_ID has no valid role ID: "${env('SESSION_PING_ROLE_ID')}"`);
  }
  for (const id of cfg.pingRoleIds) {
    if (!(await guild.roles.fetch(id).catch(() => null))) {
      console.error(`[ping] SESSION_PING_ROLE_ID ${id} is not a role in this server`);
    }
  }
  await guild.commands.set(commands);
  await ensureVerifyRoles(guild);
  console.log('Slash commands registered');

  try {
    await guild.members.fetch(); // keeps role counts accurate via the cache
    console.log('Members cached');
  } catch (err) {
    console.error(
      'Could not fetch members. Enable the "Server Members Intent" in the Developer Portal.\n',
      err.message,
    );
  }

  const loop = async () => {
    try {
      await refreshPanel();
    } catch (err) {
      console.error('[panel loop]', err.message);
    } finally {
      setTimeout(loop, cfg.intervalMs);
    }
  };
  loop();
  startProofWatcher();
  startLogWatcher();
});


/* ================================================================== */
/* MODERATION + QUARANTINE                                           */
/* ================================================================== */

/**
 * MODERATION + QUARANTINE
 *
 * Prefix commands : !systemq @user [reason]     !systemunq @user [reason]
 * Slash commands  : /warn /kick /ban /unban /timeout /untimeout /purge /slowmode /lock /unlock
 *                   /nick /role /modlogs /delcase /note /quarantine /unquarantine
 */
function setupModeration(ctx) {
  const {
    client, state, save, cfg, commands,
    shell, text, divider, fieldBlock, footerLine, avatarSection,
    oneLine, unix, fmtDur, clean, isMgmt, V2, EPHEMERAL,
  } = ctx;

  /* ---------------- config ---------------- */

  const env = (k, d = '') => (process.env[k] ?? d).trim();
  const csv = (v) => v.split(',').map((x) => x.trim()).filter(Boolean);

  const mcfg = {
    prefix: env('COMMAND_PREFIX', '!') || '!',
    quarantineRoleId: env('QUARANTINE_ROLE_ID'),
    quarantineBypassRoleIds: csv(env('QUARANTINE_BYPASS_ROLE_IDS')),
    modLogChannelId: env('MOD_LOG_CHANNEL_ID'),
    modRoleIds: csv(env('MOD_ROLE_IDS')),
    bannerUrl: env('MOD_BANNER_URL'),
    dm: env('DM_ON_MOD', 'true').toLowerCase() !== 'false',
    appealText: env('MOD_APPEAL_TEXT'),
  };

  // state (never cache these arrays, loadState() replaces them)
  state.modcases ||= [];
  state.quarantine ||= {};
  state.tempbans ||= [];

  /* ---------------- helpers ---------------- */

  // management (MGMT_ROLE_IDS / administrators) or anyone with a MOD_ROLE_IDS role
  const canModerate = (member) => isMgmt(member) || mcfg.modRoleIds.some((id) => member.roles.cache.has(id));

  function parseSpan(str) {
    const m = /^(\d+)\s*(s|m|h|d|w)$/i.exec(String(str ?? '').trim());
    if (!m) return null;
    const mult = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[m[2].toLowerCase()];
    return Number(m[1]) * mult;
  }

  function fmtSpan(ms) {
    const d = Math.floor(ms / 86_400_000);
    const h = Math.floor((ms % 86_400_000) / 3_600_000);
    const m = Math.floor((ms % 3_600_000) / 60_000);
    const p = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
    const parts = [];
    if (d) parts.push(p(d, 'day'));
    if (h) parts.push(p(h, 'hour'));
    if (m) parts.push(p(m, 'minute'));
    return parts.length ? parts.join(' ') : fmtDur(ms);
  }

  const dmNote = (r) =>
    r === true ? ' The member was sent a DM.' : r === false ? " I couldn't DM them (their DMs are closed)." : '';

  const MOD_STYLE = {
    warn: { label: 'Warning', color: 0xf1c40f },
    kick: { label: 'Kick', color: 0xe67e22 },
    ban: { label: 'Ban', color: 0xc0392b },
    unban: { label: 'Unban', color: 0x2ecc71 },
    timeout: { label: 'Timeout', color: 0xe67e22 },
    untimeout: { label: 'Timeout Removed', color: 0x2ecc71 },
    quarantine: { label: 'Quarantine', color: 0x8e1b1b },
    unquarantine: { label: 'Quarantine Lifted', color: 0x2ecc71 },
    note: { label: 'Staff Note', color: 0x5865f2 },
  };

  const MOD_DM = {
    warn: ['You have been warned', (g) => `You have received a warning in **${g}**.`],
    kick: ['You have been kicked', (g) => `You have been kicked from **${g}**.`],
    ban: ['You have been banned', (g) => `You have been banned from **${g}**.`],
    timeout: ['You have been timed out', (g) => `You have been timed out in **${g}**.`],
    untimeout: ['Your timeout was removed', (g) => `Your timeout in **${g}** has been removed.`],
    quarantine: [
      'You have been quarantined',
      (g) =>
        `Your roles in **${g}** have been removed and you have been placed in quarantine. Please wait for a member of staff to review your case, and do not leave the server.`,
    ],
    unquarantine: [
      'Your quarantine has been lifted',
      (g) => `Your quarantine in **${g}** has ended and your roles have been restored.`,
    ],
  };
  const APPEALABLE = new Set(['warn', 'kick', 'ban', 'timeout', 'quarantine']);

  function newModId() {
    let id;
    do {
      id = require('crypto').randomBytes(3).toString('hex').toUpperCase();
    } while (
      state.modcases.some((c) => c.id === id) ||
      (state.cases || []).some((c) => c.id === id)
    );
    return id;
  }

  function makeCase({ type, userId, modId, reason, durationMs = null, expiresAt = null }) {
    const c = {
      id: newModId(),
      type,
      userId,
      modId,
      reason: oneLine(reason || 'No reason provided', 500),
      durationMs,
      expiresAt,
      createdAt: Date.now(),
      voided: false,
    };
    state.modcases.push(c);
    save();
    return c;
  }

  const dropCase = (c) => {
    state.modcases = state.modcases.filter((x) => x !== c);
    save();
  };

  /* ---------------- UI ---------------- */

  function buildModCard(c) {
    const st = MOD_STYLE[c.type];
    const fields = [
      ['Member', `<@${c.userId}> (\`${c.userId}\`)`],
      ['Moderator', c.modId === 'system' ? 'System (automatic)' : `<@${c.modId}>`],
      ['Reason', c.reason],
    ];
    if (c.durationMs) fields.push(['Duration', fmtSpan(c.durationMs)]);
    if (c.expiresAt) fields.push(['Expires', `<t:${unix(c.expiresAt)}:R>`]);
    fields.push(['Case ID', `\`${c.id}\``]);

    return shell(st.color, mcfg.bannerUrl)
      .addTextDisplayComponents(text(`## ${st.label}`))
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(text(fieldBlock(fields)))
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(footerLine(c.createdAt));
  }

  function buildModDm(c, guildName) {
    const [title, intro] = MOD_DM[c.type];
    const fields = [['Reason', c.reason]];
    if (c.durationMs) fields.push(['Duration', fmtSpan(c.durationMs)]);
    if (c.expiresAt) fields.push(['Expires', `<t:${unix(c.expiresAt)}:R>`]);
    fields.push(['Case ID', `\`${c.id}\``]);

    const container = shell(MOD_STYLE[c.type].color, mcfg.bannerUrl)
      .addTextDisplayComponents(text(`## ${title}\n${intro(guildName)}`))
      .addSeparatorComponents(divider(true))
      .addTextDisplayComponents(text(fieldBlock(fields)));
    if (mcfg.appealText && APPEALABLE.has(c.type)) {
      container.addSeparatorComponents(divider()).addTextDisplayComponents(text(`-# ${mcfg.appealText}`));
    }
    container.addSeparatorComponents(divider()).addTextDisplayComponents(footerLine(c.createdAt));
    return [container];
  }

  function buildHistory(user, list) {
    const warns = list.filter((c) => c.type === 'warn' && !c.voided).length;
    const container = shell(cfg.color, '');
    avatarSection(
      container,
      user.displayAvatarURL({ extension: 'png', size: 256 }),
      text('## Moderation History'),
      text(`> **Member:** <@${user.id}>\n> **Cases:** \`${list.length}\` · **Active Warnings:** \`${warns}\``),
    );
    container.addSeparatorComponents(divider());
    if (!list.length) {
      container.addTextDisplayComponents(text('> No moderation records for this member.'));
      return container;
    }
    const shown = list.slice(0, 10);
    const body = shown
      .map((c) => {
        const reason = c.reason.length > 90 ? `${c.reason.slice(0, 87)}...` : c.reason;
        return `**\`${c.id}\`** · ${MOD_STYLE[c.type].label} · <t:${unix(c.createdAt)}:d>${c.voided ? ' · *voided*' : ''}\n> ${reason}`;
      })
      .join('\n');
    container.addTextDisplayComponents(text(body));
    if (list.length > shown.length) {
      container.addTextDisplayComponents(text(`-# Showing the latest ${shown.length} of ${list.length} cases`));
    }
    return container;
  }

  /* ---------------- DM + log ---------------- */

  async function dmModUser(userId, components) {
    if (!mcfg.dm) return null;
    try {
      const user = await client.users.fetch(userId);
      await user.send({ components, flags: V2, allowedMentions: { parse: [] } });
      return true;
    } catch (err) {
      console.error(`[mod dm] ${userId}: ${err.message}`);
      return false;
    }
  }

  async function sendLog(components) {
    if (!mcfg.modLogChannelId) return;
    try {
      const ch = await client.channels.fetch(mcfg.modLogChannelId);
      await ch.send({ components, flags: V2, allowedMentions: { parse: [] } });
    } catch (err) {
      console.error('[mod log]', err.message);
    }
  }

  const logCase = (c) => sendLog([buildModCard(c)]);
  const logLine = (title, body, color = cfg.color) =>
    sendLog([new ContainerBuilder().setAccentColor(color).addTextDisplayComponents(text(`### ${title}\n${body}`))]);

  // DM the member for this case (if that type has one)
  const dmCase = (c, guild) => (MOD_DM[c.type] ? dmModUser(c.userId, buildModDm(c, guild.name)) : null);

  /* ---------------- safety checks ---------------- */

  // kind: 'kick' | 'ban' | 'timeout' | 'manage' | undefined (only hierarchy)
  function guardTarget(actor, target, kind) {
    const g = target.guild;
    if (target.id === actor.id) return 'You cannot do that to yourself.';
    if (target.id === client.user.id) return 'I cannot do that to myself.';
    if (target.id === g.ownerId) return 'You cannot do that to the server owner.';
    // Moderators (MOD_ROLE_IDS) and management skip the "their role is higher than yours" rule.
    // The owner / self / bot protections above and the bot's own role position still apply.
    if (
      actor.id !== g.ownerId &&
      !canModerate(actor) &&
      actor.roles.highest.position <= target.roles.highest.position
    ) {
      return 'That member has a role equal to or higher than your highest role.';
    }
    const ok = { kick: target.kickable, ban: target.bannable, timeout: target.moderatable, manage: target.manageable }[kind];
    if (kind && !ok) {
      return 'I cannot do that. Their top role is above (or equal to) mine, or I am missing the permission.';
    }
    return null;
  }

  /* ---------------- quarantine ---------------- */

  async function quarantineMember(guild, actor, target, reason) {
    if (!mcfg.quarantineRoleId) return { err: 'Set QUARANTINE_ROLE_ID in the .env first.' };
    const role = await guild.roles.fetch(mcfg.quarantineRoleId).catch(() => null);
    if (!role) return { err: 'The quarantine role from the .env does not exist in this server.' };
    if (!role.editable) {
      return { err: 'I cannot assign the quarantine role. Give me Manage Roles and move my role above it.' };
    }
    if (state.quarantine[target.id]) return { err: 'That member is already quarantined.' };
    if (mcfg.quarantineBypassRoleIds.some((id) => target.roles.cache.has(id))) {
      return { err: 'That member has a quarantine bypass role and cannot be quarantined.' };
    }
    const guard = guardTarget(actor, target, 'manage');
    if (guard) return { err: guard };

    const member = await guild.members.fetch({ user: target.id, force: true });
    const myTop = guild.members.me.roles.highest.position;
    const removable = [];
    const keep = [];
    for (const r of member.roles.cache.values()) {
      if (r.id === guild.id || r.id === role.id) continue;
      if (r.managed || r.position >= myTop) keep.push(r);
      else removable.push(r);
    }

    try {
      await member.roles.set([...keep.map((r) => r.id), role.id], `Quarantined by ${actor.user.tag}: ${reason}`);
    } catch (err) {
      console.error('[quarantine]', err.message);
      return { err: 'I could not change that member\'s roles. Check my permissions and role position.' };
    }

    state.quarantine[target.id] = { roles: removable.map((r) => r.id), by: actor.id, reason, at: Date.now() };
    const c = makeCase({ type: 'quarantine', userId: target.id, modId: actor.id, reason });
    const dm = await dmCase(c, guild);
    await logCase(c);
    return { ok: true, c, dm, removed: removable.length, stuck: keep.filter((r) => !r.managed).length };
  }

  async function unquarantineMember(guild, actor, targetId, reason) {
    const q = state.quarantine[targetId];
    if (!q) return { err: 'That member is not quarantined.' };

    const member = await guild.members.fetch(targetId).catch(() => null);
    let restored = 0;
    if (member) {
      const guard = guardTarget(actor, member, 'manage');
      if (guard) return { err: guard };
      const keepNow = member.roles.cache
        .filter((r) => r.id !== guild.id && r.id !== mcfg.quarantineRoleId)
        .map((r) => r.id);
      const back = q.roles.filter((id) => {
        const r = guild.roles.cache.get(id);
        return r && r.editable && !keepNow.includes(id);
      });
      try {
        await member.roles.set([...new Set([...keepNow, ...back])], `Quarantine lifted by ${actor.user.tag}`);
        restored = back.length;
      } catch (err) {
        console.error('[unquarantine]', err.message);
        return { err: 'I could not restore that member\'s roles. Check my permissions and role position.' };
      }
    }

    delete state.quarantine[targetId];
    save();
    const c = makeCase({ type: 'unquarantine', userId: targetId, modId: actor.id, reason });
    const dm = member ? await dmCase(c, guild) : null;
    await logCase(c);
    return { ok: true, c, dm, restored, left: !member };
  }

  const quarantineText = (id, r) =>
    r.err ||
    `<@${id}> has been quarantined. ${r.removed} role${r.removed === 1 ? '' : 's'} removed. Case \`${r.c.id}\`.` +
      (r.stuck ? ` ${r.stuck} role${r.stuck === 1 ? '' : 's'} could not be removed because they are above my role.` : '') +
      dmNote(r.dm);

  const unquarantineText = (id, r) =>
    r.err ||
    (r.left
      ? `<@${id}> is no longer in the server, so their quarantine record was cleared. Case \`${r.c.id}\`.`
      : `<@${id}> was released from quarantine. ${r.restored} role${r.restored === 1 ? '' : 's'} restored. Case \`${r.c.id}\`.${dmNote(r.dm)}`);

  /* ---------------- slash command definitions ---------------- */

  const U = (o, name = 'member', d = 'Member', req = true) => o.setName(name).setDescription(d).setRequired(req);
  const R = (o, req = false) => o.setName('reason').setDescription('Reason').setRequired(req).setMaxLength(500);
  const TEXT_CH = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

  commands.push(
    new SlashCommandBuilder()
      .setName('warn')
      .setDescription('Warn a member')
      .addUserOption((o) => U(o))
      .addStringOption((o) => R(o, true))
      .toJSON(),
    new SlashCommandBuilder()
      .setName('kick')
      .setDescription('Kick a member from the server')
      .addUserOption((o) => U(o))
      .addStringOption((o) => R(o, true))
      .toJSON(),
    new SlashCommandBuilder()
      .setName('ban')
      .setDescription('Ban a user (optionally for a limited time)')
      .addUserOption((o) => U(o, 'member', 'User to ban'))
      .addStringOption((o) => R(o, true))
      .addStringOption((o) =>
        o.setName('duration').setDescription('Temporary ban length, e.g. 12h, 7d, 2w (blank = permanent)').setMaxLength(10),
      )
      .addIntegerOption((o) =>
        o.setName('delete_days').setDescription('Days of their messages to delete (0-7)').setMinValue(0).setMaxValue(7),
      )
      .toJSON(),
    new SlashCommandBuilder()
      .setName('unban')
      .setDescription('Unban a user by ID')
      .addStringOption((o) => o.setName('user_id').setDescription('User ID').setRequired(true).setMaxLength(20))
      .addStringOption((o) => R(o))
      .toJSON(),
    new SlashCommandBuilder()
      .setName('timeout')
      .setDescription('Time a member out')
      .addUserOption((o) => U(o))
      .addStringOption((o) =>
        o.setName('duration').setDescription('Length, e.g. 10m, 2h, 1d (max 28d)').setRequired(true).setMaxLength(10),
      )
      .addStringOption((o) => R(o, true))
      .toJSON(),
    new SlashCommandBuilder()
      .setName('untimeout')
      .setDescription('Remove a member\'s timeout')
      .addUserOption((o) => U(o))
      .toJSON(),
    new SlashCommandBuilder()
      .setName('purge')
      .setDescription('Bulk delete messages in this channel')
      .addIntegerOption((o) =>
        o.setName('amount').setDescription('How many messages (1-100)').setRequired(true).setMinValue(1).setMaxValue(100),
      )
      .addUserOption((o) => U(o, 'member', 'Only delete messages from this user', false))
      .toJSON(),
    new SlashCommandBuilder()
      .setName('slowmode')
      .setDescription('Set a channel\'s slowmode')
      .addIntegerOption((o) =>
        o.setName('seconds').setDescription('Seconds between messages (0 = off)').setRequired(true).setMinValue(0).setMaxValue(21600),
      )
      .addChannelOption((o) =>
        o.setName('channel').setDescription('Channel (default: this one)').addChannelTypes(...TEXT_CH),
      )
      .toJSON(),
    new SlashCommandBuilder()
      .setName('lock')
      .setDescription('Stop @everyone from sending messages in a channel')
      .addChannelOption((o) =>
        o.setName('channel').setDescription('Channel (default: this one)').addChannelTypes(...TEXT_CH),
      )
      .addStringOption((o) => R(o))
      .toJSON(),
    new SlashCommandBuilder()
      .setName('unlock')
      .setDescription('Let @everyone send messages in a channel again')
      .addChannelOption((o) =>
        o.setName('channel').setDescription('Channel (default: this one)').addChannelTypes(...TEXT_CH),
      )
      .addStringOption((o) => R(o))
      .toJSON(),
    new SlashCommandBuilder()
      .setName('nick')
      .setDescription('Change or reset a member\'s nickname')
      .addUserOption((o) => U(o))
      .addStringOption((o) => o.setName('nickname').setDescription('New nickname (blank = reset)').setMaxLength(32))
      .toJSON(),
    new SlashCommandBuilder()
      .setName('role')
      .setDescription('Add or remove a role')
      .addSubcommand((s) =>
        s
          .setName('add')
          .setDescription('Give a member a role')
          .addUserOption((o) => U(o))
          .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true)),
      )
      .addSubcommand((s) =>
        s
          .setName('remove')
          .setDescription('Take a role from a member')
          .addUserOption((o) => U(o))
          .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true)),
      )
      .toJSON(),
    new SlashCommandBuilder()
      .setName('modlogs')
      .setDescription('View all moderation cases for a member')
      .addUserOption((o) => U(o, 'member', 'Member or user'))
      .toJSON(),
    new SlashCommandBuilder()
      .setName('delcase')
      .setDescription('Void a moderation case (for example a warning)')
      .addStringOption((o) => o.setName('case').setDescription('Case ID').setRequired(true).setMaxLength(12))
      .toJSON(),
    new SlashCommandBuilder()
      .setName('note')
      .setDescription('Add a private staff note to a member\'s record')
      .addUserOption((o) => U(o))
      .addStringOption((o) => o.setName('note').setDescription('The note').setRequired(true).setMaxLength(500))
      .toJSON(),
    new SlashCommandBuilder()
      .setName('quarantine')
      .setDescription('Remove all of a member\'s roles and give them the quarantine role')
      .addUserOption((o) => U(o))
      .addStringOption((o) => R(o))
      .toJSON(),
    new SlashCommandBuilder()
      .setName('unquarantine')
      .setDescription('Release a member from quarantine and restore their roles')
      .addUserOption((o) => U(o))
      .addStringOption((o) => R(o))
      .toJSON(),
  );

  const MOD_COMMANDS = new Set([
    'warn', 'kick', 'ban', 'unban', 'timeout', 'untimeout', 'purge', 'slowmode', 'lock', 'unlock',
    'nick', 'role', 'modlogs', 'delcase', 'note', 'quarantine', 'unquarantine',
  ]);

  /* ---------------- slash handler ---------------- */

  async function handleMod(i) {
    if (!canModerate(i.member)) {
      return i.reply({ content: 'You do not have permission to use moderation commands.', flags: EPHEMERAL });
    }
    // /role is management only (MOD_ROLE_IDS is not enough)
    if (i.commandName === 'role' && !isMgmt(i.member)) {
      return i.reply({ content: 'Only management can add or remove roles.', flags: EPHEMERAL });
    }

    await i.deferReply({ flags: EPHEMERAL });

    const guild = i.guild;
    const reply = (content) => i.editReply({ content, allowedMentions: { parse: [] } });
    const reasonOf = () => oneLine(i.options.getString('reason') || 'No reason provided', 500);
    const needMember = async (user, kind) => {
      const m = await guild.members.fetch(user.id).catch(() => null);
      if (!m) return { err: 'That user is not in the server.' };
      const err = guardTarget(i.member, m, kind);
      return err ? { err } : { m };
    };
    const channelOpt = () => i.options.getChannel('channel') ?? i.channel;

    switch (i.commandName) {
      case 'warn': {
        const user = i.options.getUser('member', true);
        const r = await needMember(user);
        if (r.err) return reply(r.err);
        const c = makeCase({ type: 'warn', userId: user.id, modId: i.user.id, reason: reasonOf() });
        const dm = await dmCase(c, guild);
        await logCase(c);
        const n = state.modcases.filter((x) => x.userId === user.id && x.type === 'warn' && !x.voided).length;
        return reply(`<@${user.id}> was warned. Case \`${c.id}\` (${n} active warning${n === 1 ? '' : 's'}).${dmNote(dm)}`);
      }

      case 'kick': {
        const user = i.options.getUser('member', true);
        const r = await needMember(user, 'kick');
        if (r.err) return reply(r.err);
        const c = makeCase({ type: 'kick', userId: user.id, modId: i.user.id, reason: reasonOf() });
        const dm = await dmCase(c, guild); // must be sent before they are removed
        try {
          await r.m.kick(`${i.user.tag}: ${c.reason}`);
        } catch (err) {
          console.error('[kick]', err.message);
          dropCase(c);
          return reply('I could not kick that member. Check my permissions and role position.');
        }
        await logCase(c);
        return reply(`<@${user.id}> was kicked. Case \`${c.id}\`.${dmNote(dm)}`);
      }

      case 'ban': {
        const user = i.options.getUser('member', true);
        const durStr = i.options.getString('duration');
        const durMs = durStr ? parseSpan(durStr) : null;
        if (durStr && !durMs) return reply('Invalid duration. Use something like `12h`, `7d` or `2w`.');

        const member = await guild.members.fetch(user.id).catch(() => null);
        if (member) {
          const err = guardTarget(i.member, member, 'ban');
          if (err) return reply(err);
        } else if (user.id === i.user.id || user.id === client.user.id) {
          return reply('You cannot do that.');
        }

        const c = makeCase({
          type: 'ban',
          userId: user.id,
          modId: i.user.id,
          reason: reasonOf(),
          durationMs: durMs,
          expiresAt: durMs ? Date.now() + durMs : null,
        });
        const dm = await dmCase(c, guild);
        try {
          await guild.members.ban(user.id, {
            deleteMessageSeconds: (i.options.getInteger('delete_days') ?? 0) * 86_400,
            reason: `${i.user.tag}: ${c.reason}`,
          });
        } catch (err) {
          console.error('[ban]', err.message);
          dropCase(c);
          return reply('I could not ban that user. Check my permissions and role position.');
        }
        if (durMs) {
          state.tempbans.push({ userId: user.id, until: c.expiresAt, caseId: c.id });
          save();
        }
        await logCase(c);
        return reply(
          `<@${user.id}> was banned${durMs ? ` for ${fmtSpan(durMs)}` : ''}. Case \`${c.id}\`.${dmNote(dm)}`,
        );
      }

      case 'unban': {
        const id = i.options.getString('user_id', true).trim();
        if (!/^\d{17,20}$/.test(id)) return reply('Give me a valid user ID.');
        const ban = await guild.bans.fetch(id).catch(() => null);
        if (!ban) return reply('That user is not banned.');
        try {
          await guild.members.unban(id, `${i.user.tag}: ${reasonOf()}`);
        } catch (err) {
          console.error('[unban]', err.message);
          return reply('I could not unban that user. Check my permissions.');
        }
        state.tempbans = state.tempbans.filter((t) => t.userId !== id);
        const c = makeCase({ type: 'unban', userId: id, modId: i.user.id, reason: reasonOf() });
        await logCase(c);
        return reply(`<@${id}> was unbanned. Case \`${c.id}\`.`);
      }

      case 'timeout': {
        const user = i.options.getUser('member', true);
        const ms = parseSpan(i.options.getString('duration', true));
        if (!ms) return reply('Invalid duration. Use something like `10m`, `2h` or `1d`.');
        if (ms > 28 * 86_400_000) return reply('Discord only allows timeouts of up to 28 days.');
        const r = await needMember(user, 'timeout');
        if (r.err) return reply(r.err);
        const c = makeCase({
          type: 'timeout',
          userId: user.id,
          modId: i.user.id,
          reason: reasonOf(),
          durationMs: ms,
          expiresAt: Date.now() + ms,
        });
        try {
          await r.m.timeout(ms, `${i.user.tag}: ${c.reason}`);
        } catch (err) {
          console.error('[timeout]', err.message);
          dropCase(c);
          return reply('I could not time that member out. Check my permissions and role position.');
        }
        const dm = await dmCase(c, guild);
        await logCase(c);
        return reply(`<@${user.id}> was timed out for ${fmtSpan(ms)}. Case \`${c.id}\`.${dmNote(dm)}`);
      }

      case 'untimeout': {
        const user = i.options.getUser('member', true);
        const r = await needMember(user, 'timeout');
        if (r.err) return reply(r.err);
        if (!r.m.isCommunicationDisabled()) return reply('That member is not timed out.');
        try {
          await r.m.timeout(null, `Timeout removed by ${i.user.tag}`);
        } catch (err) {
          console.error('[untimeout]', err.message);
          return reply('I could not remove that timeout.');
        }
        const c = makeCase({ type: 'untimeout', userId: user.id, modId: i.user.id, reason: 'Timeout removed' });
        const dm = await dmCase(c, guild);
        await logCase(c);
        return reply(`<@${user.id}> is no longer timed out. Case \`${c.id}\`.${dmNote(dm)}`);
      }

      case 'purge': {
        const amount = i.options.getInteger('amount', true);
        const user = i.options.getUser('member');
        const ch = i.channel;
        if (!ch || typeof ch.bulkDelete !== 'function') return reply('I cannot purge messages here.');
        try {
          let deleted;
          if (user) {
            const fetched = await ch.messages.fetch({ limit: 100 });
            const pool = [...fetched.filter((m) => m.author.id === user.id).values()].slice(0, amount);
            deleted = await ch.bulkDelete(pool, true);
          } else {
            deleted = await ch.bulkDelete(amount, true);
          }
          await logLine(
            'Messages Purged',
            `> <@${i.user.id}> deleted **${deleted.size}** message${deleted.size === 1 ? '' : 's'} in <#${ch.id}>${user ? ` from <@${user.id}>` : ''}.`,
          );
          return reply(`Deleted ${deleted.size} message${deleted.size === 1 ? '' : 's'}. (Discord cannot bulk delete messages older than 14 days.)`);
        } catch (err) {
          console.error('[purge]', err.message);
          return reply('I could not delete messages. Check that I have Manage Messages here.');
        }
      }

      case 'slowmode': {
        const seconds = i.options.getInteger('seconds', true);
        const ch = channelOpt();
        try {
          await ch.setRateLimitPerUser(seconds, `Set by ${i.user.tag}`);
        } catch (err) {
          console.error('[slowmode]', err.message);
          return reply('I could not change the slowmode. Check that I have Manage Channels.');
        }
        await logLine('Slowmode Changed', `> <@${i.user.id}> set slowmode in <#${ch.id}> to **${seconds ? `${seconds}s` : 'off'}**.`);
        return reply(`Slowmode in <#${ch.id}> is now ${seconds ? `${seconds} seconds` : 'off'}.`);
      }

      case 'lock':
      case 'unlock': {
        const lock = i.commandName === 'lock';
        const ch = channelOpt();
        try {
          await ch.permissionOverwrites.edit(
            guild.roles.everyone,
            { SendMessages: lock ? false : null },
            { reason: `${lock ? 'Locked' : 'Unlocked'} by ${i.user.tag}: ${reasonOf()}` },
          );
        } catch (err) {
          console.error('[lock]', err.message);
          return reply('I could not change that channel. Check that I have Manage Channels / Manage Roles there.');
        }
        await logLine(
          `Channel ${lock ? 'Locked' : 'Unlocked'}`,
          `> <@${i.user.id}> ${lock ? 'locked' : 'unlocked'} <#${ch.id}>.\n> **Reason:** ${reasonOf()}`,
          lock ? 0xc0392b : 0x2ecc71,
        );
        return reply(`<#${ch.id}> has been ${lock ? 'locked' : 'unlocked'}.`);
      }

      case 'nick': {
        const user = i.options.getUser('member', true);
        const r = await needMember(user, 'manage');
        if (r.err) return reply(r.err);
        const nick = i.options.getString('nickname');
        try {
          await r.m.setNickname(nick || null, `Changed by ${i.user.tag}`);
        } catch (err) {
          console.error('[nick]', err.message);
          return reply('I could not change that nickname.');
        }
        return reply(nick ? `Nickname for <@${user.id}> set to \`${clean(nick, 32)}\`.` : `Nickname for <@${user.id}> reset.`);
      }

      case 'role': {
        const add = i.options.getSubcommand() === 'add';
        const user = i.options.getUser('member', true);
        const role = i.options.getRole('role', true);
        const r = await needMember(user, 'manage');
        if (r.err) return reply(r.err);
        if (role.id === guild.id || role.managed) return reply('That role cannot be assigned manually.');
        if (i.user.id !== guild.ownerId && role.position >= i.member.roles.highest.position) {
          return reply('That role is equal to or higher than your highest role.');
        }
        if (!role.editable) return reply('I cannot manage that role. Move my role above it.');
        try {
          if (add) await r.m.roles.add(role.id, `Added by ${i.user.tag}`);
          else await r.m.roles.remove(role.id, `Removed by ${i.user.tag}`);
        } catch (err) {
          console.error('[role]', err.message);
          return reply('I could not change that role.');
        }
        await logLine(
          add ? 'Role Added' : 'Role Removed',
          `> <@${i.user.id}> ${add ? 'gave' : 'removed'} <@&${role.id}> ${add ? 'to' : 'from'} <@${user.id}>.`,
        );
        return reply(`${add ? 'Added' : 'Removed'} <@&${role.id}> ${add ? 'to' : 'from'} <@${user.id}>.`);
      }

      case 'modlogs': {
        const user = i.options.getUser('member', true);
        const list = state.modcases.filter((c) => c.userId === user.id).sort((a, b) => b.createdAt - a.createdAt);
        return i.editReply({ components: [buildHistory(user, list)], flags: V2, allowedMentions: { parse: [] } });
      }

      case 'delcase': {
        const id = i.options.getString('case', true).trim().replace('#', '').toUpperCase();
        const c = state.modcases.find((x) => x.id === id);
        if (!c) return reply(`No moderation case found with ID \`${id}\`.`);
        if (c.voided) return reply(`Case \`${id}\` is already voided.`);
        c.voided = true;
        c.voidedBy = i.user.id;
        save();
        await logLine('Case Voided', `> <@${i.user.id}> voided case \`${id}\` (${MOD_STYLE[c.type].label}) for <@${c.userId}>.`);
        return reply(`Case \`${id}\` was voided.`);
      }

      case 'note': {
        const user = i.options.getUser('member', true);
        const c = makeCase({ type: 'note', userId: user.id, modId: i.user.id, reason: i.options.getString('note', true) });
        return reply(`Note added to <@${user.id}>'s record. Case \`${c.id}\`.`);
      }

      case 'quarantine': {
        const user = i.options.getUser('member', true);
        const m = await guild.members.fetch(user.id).catch(() => null);
        if (!m) return reply('That user is not in the server.');
        return reply(quarantineText(user.id, await quarantineMember(guild, i.member, m, reasonOf())));
      }

      case 'unquarantine': {
        const user = i.options.getUser('member', true);
        return reply(unquarantineText(user.id, await unquarantineMember(guild, i.member, user.id, reasonOf())));
      }
    }
  }

  client.on('interactionCreate', async (i) => {
    if (!i.isChatInputCommand() || !MOD_COMMANDS.has(i.commandName)) return;
    try {
      await handleMod(i);
    } catch (err) {
      console.error('[moderation]', err);
      const payload = { content: 'Something went wrong. Check the bot console.', flags: EPHEMERAL };
      if (i.deferred || i.replied) i.followUp(payload).catch(() => {});
      else i.reply(payload).catch(() => {});
    }
  });

  /* ---------------- prefix commands: !systemq / !systemunq ---------------- */

  client.on('messageCreate', async (m) => {
    try {
      if (m.author.bot || !m.guild || m.guild.id !== cfg.guildId) return;
      if (!m.content.startsWith(mcfg.prefix)) return;

      const [cmdRaw, ...args] = m.content.slice(mcfg.prefix.length).trim().split(/\s+/);
      const cmd = (cmdRaw || '').toLowerCase();
      if (cmd !== 'systemq' && cmd !== 'systemunq') return;

      const say = (content) =>
        m.reply({ content, allowedMentions: { parse: [], repliedUser: false } }).catch(() => {});

      if (!m.member || !canModerate(m.member)) return say('You do not have permission to use this command.');

      const first = args[0] || '';
      const id = first.match(/^<@!?(\d{17,20})>$/)?.[1] ?? (/^\d{17,20}$/.test(first) ? first : null);
      if (!id) return say(`Usage: \`${mcfg.prefix}${cmd} @user [reason]\``);

      const reason = oneLine(args.slice(1).join(' ') || 'No reason provided', 500);

      if (cmd === 'systemq') {
        const target = await m.guild.members.fetch(id).catch(() => null);
        if (!target) return say('I could not find that member in the server.');
        return say(quarantineText(id, await quarantineMember(m.guild, m.member, target, reason)));
      }
      return say(unquarantineText(id, await unquarantineMember(m.guild, m.member, id, reason)));
    } catch (err) {
      console.error('[prefix]', err);
    }
  });

  // someone who was quarantined and rejoins gets the quarantine role straight back
  client.on('guildMemberAdd', async (member) => {
    try {
      if (member.guild.id !== cfg.guildId || !state.quarantine[member.id] || !mcfg.quarantineRoleId) return;
      await member.roles.add(mcfg.quarantineRoleId, 'Still quarantined');
    } catch (err) {
      console.error('[quarantine rejoin]', err.message);
    }
  });

  /* ---------------- temp ban expiry ---------------- */

  client.once('clientReady', () => {
    const tick = async () => {
      try {
        const now = Date.now();
        const due = state.tempbans.filter((t) => t.until <= now);
        if (!due.length) return;
        const guild = await client.guilds.fetch(cfg.guildId).catch(() => null);
        if (!guild) return;
        for (const t of due) {
          try {
            await guild.members.unban(t.userId, 'Temporary ban expired');
          } catch (err) {
            if (err.code !== 10026) {
              console.error('[tempban]', err.message); // 10026 = already unbanned
              continue;
            }
          }
          state.tempbans = state.tempbans.filter((x) => x !== t);
          save();
          const c = makeCase({ type: 'unban', userId: t.userId, modId: 'system', reason: 'Temporary ban expired' });
          await logCase(c);
        }
      } catch (err) {
        console.error('[tempban watcher]', err.message);
      }
    };
    tick();
    setInterval(tick, 60_000);
  });
}

/* ================================================================== */
/* SERVER EVENT LOG                                                  */
/* ================================================================== */

/**
 * SERVER EVENT LOG
 *
 * .env:  EVENT_LOG_CHANNEL_ID=channelid      (leave blank to turn event logging off)
 *
 * Logs: members joining / leaving / kicked / banned / unbanned / timed out, nickname and role changes,
 * deleted / edited / purged messages, channel + role create / delete / edit, voice join / leave / move
 * and server name changes. "By" and "Reason" come from the audit log, so give the bot View Audit Log.
 */
function setupEventLog(ctx) {
  const { client, cfg, text, divider, footerLine, clean, unix, V2 } = ctx;

  const channelId = String(process.env.EVENT_LOG_CHANNEL_ID ?? '').trim();
  if (!channelId) {
    console.log('[eventlog] EVENT_LOG_CHANNEL_ID is blank, server event logging is off');
    return;
  }
  console.log(`[eventlog] logging server events to channel ${channelId}`);

  // message ids the bot deleted on purpose, so they are not logged twice
  ctx.silentDeletes = new Set();

  const COLORS = {
    join: 0x2ecc71,
    leave: 0xe67e22,
    ban: 0xc0392b,
    unban: 0x2ecc71,
    update: cfg.color,
    delete: 0xc0392b,
    edit: 0xf1c40f,
    voice: 0x5865f2,
    channel: 0x3498db,
    role: 0x9b59b6,
  };

  /* ---------------- helpers ---------------- */

  const clip = (s, n = 900) => {
    const str = String(s ?? '');
    return str.length > n ? `${str.slice(0, n - 1)}…` : str;
  };
  const quote = (s, n = 900) =>
    clip(s, n)
      .split('\n')
      .map((l) => `> ${l}`)
      .join('\n');
  const who = (id) => `<@${id}> · \`${id}\``;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const hex = (n) => `#${Number(n).toString(16).padStart(6, '0')}`;

  let channel = null;
  async function send(title, lines, color = cfg.color) {
    try {
      channel ||= await client.channels.fetch(channelId);
      const body = lines.filter(Boolean).join('\n');
      const c = new ContainerBuilder()
        .setAccentColor(color)
        .addTextDisplayComponents(text(`### ${title}\n${clip(body, 3400)}`))
        .addSeparatorComponents(divider())
        .addTextDisplayComponents(footerLine(Date.now()));
      await channel.send({ components: [c], flags: V2, allowedMentions: { parse: [] } });
    } catch (err) {
      channel = null;
      console.error('[eventlog]', err.message);
    }
  }

  // other sections can post to the same channel
  ctx.logEvent = (title, lines, color) => send(title, lines, color);

  // who did it, from the audit log (needs View Audit Log; silently skipped if the bot cannot see it)
  async function audit(guild, type, targetId) {
    try {
      const logs = await guild.fetchAuditLogs({ type, limit: 8 });
      return (
        logs.entries.find((e) => (!targetId || e.targetId === targetId) && Date.now() - e.createdTimestamp < 15_000) ||
        null
      );
    } catch {
      return null;
    }
  }
  const exec = (e) => (e?.executor ? `> **By:** <@${e.executor.id}>` : null);
  const why = (r) => (r ? `> **Reason:** ${clip(r, 300)}` : null);

  const mine = (guildId) => guildId === cfg.guildId;

  const on = (event, fn) =>
    client.on(event, async (...args) => {
      try {
        await fn(...args);
      } catch (err) {
        console.error(`[eventlog:${event}]`, err.message);
      }
    });

  /* ---------------- members ---------------- */

  on('guildMemberAdd', async (m) => {
    if (!mine(m.guild.id)) return;
    await send(
      m.user.bot ? 'Bot Added' : 'Member Joined',
      [
        `> **Member:** ${who(m.id)}`,
        `> **Account Created:** <t:${unix(m.user.createdTimestamp)}:R>`,
        `> **Member Count:** \`${m.guild.memberCount}\``,
      ],
      COLORS.join,
    );
  });

  on('guildMemberRemove', async (m) => {
    if (!mine(m.guild.id)) return;
    await sleep(1200);
    if (await audit(m.guild, AuditLogEvent.MemberBanAdd, m.id)) return; // the ban log covers this
    const kick = await audit(m.guild, AuditLogEvent.MemberKick, m.id);
    const roles = m.roles?.cache
      ? [...m.roles.cache.filter((r) => r.id !== m.guild.id).values()]
          .slice(0, 15)
          .map((r) => `<@&${r.id}>`)
          .join(' ')
      : '';
    await send(
      kick ? 'Member Kicked' : 'Member Left',
      [
        `> **Member:** ${who(m.id)}`,
        m.joinedTimestamp ? `> **Joined:** <t:${unix(m.joinedTimestamp)}:R>` : null,
        roles ? `> **Roles:** ${roles}` : null,
        exec(kick),
        why(kick?.reason),
      ],
      COLORS.leave,
    );
  });

  on('guildBanAdd', async (ban) => {
    if (!mine(ban.guild.id)) return;
    try {
      if (ban.partial) ban = await ban.fetch();
    } catch {
      /* keep the partial ban */
    }
    await sleep(1200);
    const e = await audit(ban.guild, AuditLogEvent.MemberBanAdd, ban.user.id);
    await send(
      'Member Banned',
      [`> **Member:** ${who(ban.user.id)}`, exec(e), why(ban.reason ?? e?.reason)],
      COLORS.ban,
    );
  });

  on('guildBanRemove', async (ban) => {
    if (!mine(ban.guild.id)) return;
    await sleep(1200);
    const e = await audit(ban.guild, AuditLogEvent.MemberBanRemove, ban.user.id);
    await send('Member Unbanned', [`> **Member:** ${who(ban.user.id)}`, exec(e), why(e?.reason)], COLORS.unban);
  });

  on('guildMemberUpdate', async (o, n) => {
    if (!mine(n.guild.id) || !o || o.partial) return;

    if (o.nickname !== n.nickname) {
      await send(
        'Nickname Changed',
        [
          `> **Member:** ${who(n.id)}`,
          `> **Before:** \`${clean(o.nickname ?? 'None', 40)}\``,
          `> **After:** \`${clean(n.nickname ?? 'None', 40)}\``,
        ],
        COLORS.update,
      );
    }

    const before = new Set(o.roles.cache.keys());
    const after = new Set(n.roles.cache.keys());
    const added = [...after].filter((id) => !before.has(id));
    const removed = [...before].filter((id) => !after.has(id));
    if (added.length || removed.length) {
      await sleep(1200);
      const e = await audit(n.guild, AuditLogEvent.MemberRoleUpdate, n.id);
      await send(
        'Member Roles Updated',
        [
          `> **Member:** ${who(n.id)}`,
          added.length ? `> **Added:** ${added.map((id) => `<@&${id}>`).join(' ')}` : null,
          removed.length ? `> **Removed:** ${removed.map((id) => `<@&${id}>`).join(' ')}` : null,
          exec(e),
        ],
        COLORS.update,
      );
    }

    const was = o.communicationDisabledUntilTimestamp;
    const now = n.communicationDisabledUntilTimestamp;
    if (was !== now) {
      if (now && now > Date.now()) {
        await sleep(1200);
        const e = await audit(n.guild, AuditLogEvent.MemberUpdate, n.id);
        await send(
          'Member Timed Out',
          [
            `> **Member:** ${who(n.id)}`,
            `> **Until:** <t:${unix(now)}:f> (<t:${unix(now)}:R>)`,
            exec(e),
            why(e?.reason),
          ],
          COLORS.leave,
        );
      } else if (was && was > Date.now()) {
        await send('Timeout Removed', [`> **Member:** ${who(n.id)}`], COLORS.unban);
      }
    }
  });

  /* ---------------- messages ---------------- */

  on('messageDelete', async (m) => {
    if (!mine(m.guildId) || m.channelId === channelId) return;
    if (ctx.silentDeletes.delete(m.id)) return;
    if (m.author?.bot) return;
    const files = m.attachments?.size ? [...m.attachments.values()].map((a) => `\`${clean(a.name, 40)}\``).join(', ') : '';
    await send(
      'Message Deleted',
      [
        m.author ? `> **Author:** ${who(m.author.id)}` : '> **Author:** unknown (message was not cached)',
        `> **Channel:** <#${m.channelId}>`,
        m.content ? `> **Content:**\n${quote(m.content)}` : null,
        files ? `> **Attachments:** ${files}` : null,
      ],
      COLORS.delete,
    );
  });

  on('messageUpdate', async (o, n) => {
    if (n.partial) n = await n.fetch();
    if (!mine(n.guildId) || n.channelId === channelId || n.author?.bot) return;
    if (o.content == null || o.content === n.content) return; // embeds loading, or the old text is unknown
    await send(
      'Message Edited',
      [
        `> **Author:** ${who(n.author.id)}`,
        `> **Channel:** <#${n.channelId}> · [Jump to message](${n.url})`,
        `> **Before:**\n${quote(o.content, 700)}`,
        `> **After:**\n${quote(n.content, 700)}`,
      ],
      COLORS.edit,
    );
  });

  on('messageDeleteBulk', async (msgs, ch) => {
    if (!mine(ch.guildId) || ch.id === channelId) return;
    await send('Messages Purged', [`> **Channel:** <#${ch.id}>`, `> **Amount:** \`${msgs.size}\``], COLORS.delete);
  });

  /* ---------------- channels ---------------- */

  on('channelCreate', async (ch) => {
    if (!ch.guild || !mine(ch.guild.id)) return;
    await sleep(1200);
    const e = await audit(ch.guild, AuditLogEvent.ChannelCreate, ch.id);
    await send(
      'Channel Created',
      [
        `> **Channel:** <#${ch.id}> (\`${clean(ch.name, 60)}\`)`,
        `> **Type:** ${ChannelType[ch.type] ?? ch.type}`,
        exec(e),
      ],
      COLORS.channel,
    );
  });

  on('channelDelete', async (ch) => {
    if (!ch.guild || !mine(ch.guild.id)) return;
    await sleep(1200);
    const e = await audit(ch.guild, AuditLogEvent.ChannelDelete, ch.id);
    await send(
      'Channel Deleted',
      [
        `> **Channel:** \`#${clean(ch.name, 60)}\` · \`${ch.id}\``,
        `> **Type:** ${ChannelType[ch.type] ?? ch.type}`,
        exec(e),
      ],
      COLORS.delete,
    );
  });

  on('channelUpdate', async (o, n) => {
    if (!n.guild || !mine(n.guild.id)) return;
    const changes = [];
    if (o.name !== n.name) changes.push(`> **Name:** \`${clean(o.name, 60)}\` → \`${clean(n.name, 60)}\``);
    if (o.topic !== n.topic) changes.push('> **Topic** was changed');
    if (!changes.length) return;
    await sleep(1200);
    const e = await audit(n.guild, AuditLogEvent.ChannelUpdate, n.id);
    await send('Channel Updated', [`> **Channel:** <#${n.id}>`, ...changes, exec(e)], COLORS.channel);
  });

  /* ---------------- roles ---------------- */

  on('roleCreate', async (r) => {
    if (!mine(r.guild.id)) return;
    await sleep(1200);
    const e = await audit(r.guild, AuditLogEvent.RoleCreate, r.id);
    await send('Role Created', [`> **Role:** <@&${r.id}> (\`${clean(r.name, 60)}\`)`, exec(e)], COLORS.role);
  });

  on('roleDelete', async (r) => {
    if (!mine(r.guild.id)) return;
    await sleep(1200);
    const e = await audit(r.guild, AuditLogEvent.RoleDelete, r.id);
    await send('Role Deleted', [`> **Role:** \`${clean(r.name, 60)}\` · \`${r.id}\``, exec(e)], COLORS.delete);
  });

  on('roleUpdate', async (o, n) => {
    if (!mine(n.guild.id)) return;
    const changes = [];
    if (o.name !== n.name) changes.push(`> **Name:** \`${clean(o.name, 60)}\` → \`${clean(n.name, 60)}\``);
    if (o.color !== n.color) changes.push(`> **Colour:** \`${hex(o.color)}\` → \`${hex(n.color)}\``);
    if (o.permissions.bitfield !== n.permissions.bitfield) {
      const gained = o.permissions.missing(n.permissions); // permissions the new role has that the old one did not
      const lost = n.permissions.missing(o.permissions);
      if (gained.length) changes.push(`> **Permissions added:** ${clip(gained.join(', '), 400)}`);
      if (lost.length) changes.push(`> **Permissions removed:** ${clip(lost.join(', '), 400)}`);
    }
    if (!changes.length) return;
    await sleep(1200);
    const e = await audit(n.guild, AuditLogEvent.RoleUpdate, n.id);
    await send('Role Updated', [`> **Role:** <@&${n.id}>`, ...changes, exec(e)], COLORS.role);
  });

  /* ---------------- voice + server ---------------- */

  on('voiceStateUpdate', async (o, n) => {
    if (!mine(n.guild.id) || o.channelId === n.channelId) return;
    const id = n.id || o.id;
    if (!o.channelId) {
      await send('Voice Join', [`> **Member:** ${who(id)}`, `> **Channel:** <#${n.channelId}>`], COLORS.voice);
    } else if (!n.channelId) {
      await send('Voice Leave', [`> **Member:** ${who(id)}`, `> **Channel:** <#${o.channelId}>`], COLORS.voice);
    } else {
      await send(
        'Voice Move',
        [`> **Member:** ${who(id)}`, `> **From:** <#${o.channelId}>`, `> **To:** <#${n.channelId}>`],
        COLORS.voice,
      );
    }
  });

  on('guildUpdate', async (o, n) => {
    if (!mine(n.id) || o.name === n.name) return;
    await sleep(1200);
    const e = await audit(n, AuditLogEvent.GuildUpdate);
    await send(
      'Server Updated',
      [`> **Name:** \`${clean(o.name, 60)}\` → \`${clean(n.name, 60)}\``, exec(e)],
      COLORS.update,
    );
  });
}

/* ================================================================== */
/* INFO EMBEDS (!sendcoc ...)                                         */
/* ================================================================== */

/**
 * INFO EMBEDS
 *
 *   !sendcoc            -> posts the Chain of Command in this channel
 *   !sendcoc #channel   -> posts it in another channel
 *   !senddepembed       -> posts the Departments card (banner: DEPARTMENT_BANNER_URL in .env)
 *
 * Management (MGMT_ROLE_IDS) or Administrator only. The command message is deleted afterwards.
 * To add another embed, add an entry to EMBEDS below (key = command name without the prefix).
 */
function setupEmbeds(ctx) {
  const { client, cfg, isMgmt, text, divider, V2 } = ctx;

  const prefix = String(process.env.COMMAND_PREFIX ?? '!').trim() || '!';
  const gallery = (url) => new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(url));

  // banner on top, the text, footer strip at the bottom (same layout as the session panel)
  function card(blocks, { color = cfg.color, banner = cfg.bannerUrl, footer = cfg.footerUrl } = {}) {
    const c = new ContainerBuilder().setAccentColor(color);
    if (banner) c.addMediaGalleryComponents(gallery(banner)).addSeparatorComponents(divider());
    for (const b of Array.isArray(blocks) ? blocks : [blocks]) c.addTextDisplayComponents(text(b));
    if (footer) c.addSeparatorComponents(divider()).addMediaGalleryComponents(gallery(footer));
    return [c];
  }

  const LINE = '▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬';

  const CHAIN_OF_COMMAND = [
    '# CHAIN OF COMMAND',
    '*The official command structure of the Los Angeles State Roleplay, listed from highest rank to lowest.*',
    '',
    LINE,
    '',
    '<@&1555123918401175582>',
    '> <@&1554932074396262521> — <@1341803243835232337> and <@1500208368768254094>',
    '> <@&1554932143363195100> — <@1569827943956348962> and <@1360880570640371784>',
    '> <@&1554932440735420457> — <@1526041131232661626> and <@1516910005322776765> and <@1436049778952765532>',
    '',
    LINE,
    '',
    '<@&1554936752836448316>',
    '> <@&1554932453657944174> — <@1554547353812209755>',
    '> <@&1554932453800419378> — N/A',
    '> <@&1554932454966436022> — N/A',
    '',
    LINE,
    '',
    '<@&1554932456677838938> — N/A',
    '',
    LINE,
    '',
    '<@&1554936752152641667>',
    '> <@&1554932455402901614>',
    '> <@&1554932451300614294>',
    '> <@&1554932457143406785>',
    '> <@&1554932457219039333>',
    '',
    LINE,
    '',
    '<@&1554936748717637782>',
    '> <@&1554932458284388392>',
    '> <@&1554932458791768074>',
    '> <@&1554932459366518834>',
    '> <@&1554932459840348190>',
    '> <@&1554932800539336796>',
    '',
    LINE,
    '',
    '<@&1554936748834951419>',
    '> <@&1554935966479683655>',
    '> <@&1581012155770208257>',
    '> <@&1554935974666964993>',
    '> <@&1554935975249969152>',
    '> <@&1554935975698899026>',
    '',
    LINE,
    '',
    '<@&1554936750026268682>',
    '> <@&1554935976919310488>',
    '> <@&1554935977288540281>',
    '> <@&1554935977774940160>',
    '> <@&1554936656874836118>',
    '> <@&1554936747278729367>',
    '',
    LINE,
    '',
    '<@&1554943735442444299>',
  ].join('\n');

  const DEPARTMENTS = [
    '# 🌴 Los Angeles State Roleplay __Departments__',
    '',
    '- [**Los Angeles County Sheriff Department**](https://discord.gg/WD3fCFWHzE)',
    '- [**California Highway Patrol Department**](https://discord.gg/jyYmegp2M)',
    '- [**Los Angeles Fire Department**](https://discord.gg/J4BZmEcxY)',
    '- [**Los Angeles Police Department**](https://discord.gg/hu37p3Z99S)',
    '- [**Los Angeles SWAT Department**](https://discord.gg/9bzQ8SHaf)',
    '- [**Los Angeles EMS Department**](https://discord.gg/Fz3Scc8b)',
    '',
    '> Here are all of the **LASRP Departments**! If you would like to open a new Department or manage one, please open a __Directive+__ ticket in <#1555195399520784436>.',
  ].join('\n');

  // own top banner (DEPARTMENT_BANNER_URL in .env), same footer as the other cards
  const DEPARTMENT_BANNER = String(process.env.DEPARTMENT_BANNER_URL ?? '').trim() || cfg.bannerUrl;

  // command name (without prefix) -> function returning the message components
  const EMBEDS = {
    sendcoc: () => card(CHAIN_OF_COMMAND),
    senddepembed: () => card(DEPARTMENTS, { banner: DEPARTMENT_BANNER }),
  };

  client.on('messageCreate', async (m) => {
    try {
      if (m.author.bot || !m.guild || m.guild.id !== cfg.guildId) return;
      if (!m.content.startsWith(prefix)) return;

      const cmd = (m.content.slice(prefix.length).trim().split(/\s+/)[0] || '').toLowerCase();
      const build = EMBEDS[cmd];
      if (!build) return;

      const say = (content) =>
        m.reply({ content, allowedMentions: { parse: [], repliedUser: false } }).catch(() => {});

      if (!m.member || !isMgmt(m.member)) return say('This command is restricted to management.');

      const target = m.mentions.channels.first() || m.channel;
      if (!target?.isTextBased()) return say('I cannot send messages in that channel.');

      try {
        // parse: [] -> mentions show as names but nobody gets pinged
        await target.send({ components: build(), flags: V2, allowedMentions: { parse: [] } });
      } catch (err) {
        console.error(`[embeds:${cmd}]`, err.message);
        return say('I could not post that. Check my permissions in the channel (and that the image links still work).');
      }

      // remove the command message, without the event log logging it
      ctx.silentDeletes?.add(m.id);
      await m.delete().catch(() => ctx.silentDeletes?.delete(m.id));

      if (target.id !== m.channel.id) {
        await m.channel
          .send({ content: `Posted in ${target}.`, allowedMentions: { parse: [] } })
          .then((r) => setTimeout(() => r.delete().catch(() => {}), 5000))
          .catch(() => {});
      }
    } catch (err) {
      console.error('[embeds]', err);
    }
  });

  console.log(`[embeds] loaded: ${Object.keys(EMBEDS).map((k) => prefix + k).join(', ')}`);
}

/* ================================================================== */
/* WELCOME + VERIFICATION PANEL                                       */
/* ================================================================== */

/**
 * WELCOME + VERIFICATION PANEL
 *
 * .env:
 *   WELCOME_CHANNEL_ID=channelid           where the welcome message is posted (blank = no message)
 *   JOIN_ROLE_IDS=id,id                    roles given automatically when someone joins
 *   VERIFIED_ROLE_IDS=id,id                roles given when someone presses Verify (all other roles are removed)
 *   VERIFY_BANNER_URL= / VERIFY_FOOTER_URL= optional, fall back to BANNER_URL / FOOTER_URL
 *
 *   !sendverify            -> posts the verification panel in this channel (management only)
 *   !sendverify #channel   -> posts it in another channel
 */
function setupWelcome(ctx) {
  const ids = (v) => [...new Set(String(v ?? '').match(/\d{17,20}/g) || [])];
  const wcfg = {
    prefix: String(process.env.COMMAND_PREFIX ?? '!').trim() || '!',
    welcomeChannelId: env('WELCOME_CHANNEL_ID'),
    joinRoleIds: ids(process.env.JOIN_ROLE_IDS),
    verifiedRoleIds: ids(process.env.VERIFIED_ROLE_IDS),
    bannerUrl: env('VERIFY_BANNER_URL') || cfg.bannerUrl,
    footerUrl: env('VERIFY_FOOTER_URL') || cfg.footerUrl,
  };
  const VERIFY_BUTTON_ID = 'lasrp_gate_verify';
  const ordinal = (n) => {
    const s = ['th', 'st', 'nd', 'rd'];
    const v = n % 100;
    return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
  };

  /* ---------------- welcome message + join roles ---------------- */

  client.on('guildMemberAdd', async (m) => {
    try {
      if (m.guild.id !== cfg.guildId || m.user.bot) return;

      // roles on join (skipped for quarantined members who rejoin)
      if (wcfg.joinRoleIds.length && !state.quarantine?.[m.id]) {
        await m.roles.add(wcfg.joinRoleIds, 'Join roles').catch((err) => console.error('[join roles]', err.message));
      }

      // plain welcome message (no embed)
      if (wcfg.welcomeChannelId) {
        const ch = await client.channels.fetch(wcfg.welcomeChannelId).catch(() => null);
        if (ch?.isTextBased()) {
          await ch.send({
            content: `🌴 Welcome to **${cfg.serverName}**, <@${m.id}>! You are our **${ordinal(m.guild.memberCount)}** member.`,
            allowedMentions: { users: [m.id] },
          });
        }
      }
    } catch (err) {
      console.error('[welcome]', err.message);
    }
  });

  /* ---------------- verification panel ---------------- */

  function buildVerifyPanel() {
    const c = shell(cfg.color, wcfg.bannerUrl)
      .addTextDisplayComponents(
        text(
          `## ${cfg.serverName} | Verification\n` +
            `> Welcome to **${cfg.serverName}**! To gain access to the rest of the server, please verify yourself by pressing the button below.\n` +
            '> By verifying, you confirm that you have read and agree to follow our server rules.',
        ),
      )
      .addSeparatorComponents(divider())
      .addActionRowComponents(
        new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(VERIFY_BUTTON_ID).setLabel('Verify').setStyle(ButtonStyle.Success),
        ),
      );
    if (wcfg.footerUrl) c.addSeparatorComponents(divider()).addMediaGalleryComponents(gallery(wcfg.footerUrl));
    return [c];
  }

  // !sendverify [#channel]
  client.on('messageCreate', async (m) => {
    try {
      if (m.author.bot || !m.guild || m.guild.id !== cfg.guildId) return;
      if (!m.content.startsWith(wcfg.prefix)) return;
      const cmd = (m.content.slice(wcfg.prefix.length).trim().split(/\s+/)[0] || '').toLowerCase();
      if (cmd !== 'sendverify') return;

      const say = (content) => m.reply({ content, allowedMentions: { parse: [], repliedUser: false } }).catch(() => {});
      if (!m.member || !isMgmt(m.member)) return say('This command is restricted to management.');
      if (!wcfg.verifiedRoleIds.length) return say('Set VERIFIED_ROLE_IDS in the .env first.');

      const target = m.mentions.channels.first() || m.channel;
      if (!target?.isTextBased()) return say('I cannot send messages in that channel.');
      try {
        await target.send({ components: buildVerifyPanel(), flags: V2 });
      } catch (err) {
        console.error('[sendverify]', err.message);
        return say('I could not post the panel. Check my permissions in the channel (and that the image links still work).');
      }
      ctx.silentDeletes?.add(m.id);
      await m.delete().catch(() => ctx.silentDeletes?.delete(m.id));
    } catch (err) {
      console.error('[sendverify]', err);
    }
  });

  // Verify button: removes every role the bot can remove, then gives VERIFIED_ROLE_IDS
  client.on('interactionCreate', async (i) => {
    if (!i.isButton() || i.customId !== VERIFY_BUTTON_ID) return;
    const done = (title, body, color = cfg.color) =>
      i.editReply({ components: [note(title, body, color)], flags: V2, allowedMentions: { parse: [] } });
    try {
      await i.deferReply({ flags: EPHEMERAL });
      if (!wcfg.verifiedRoleIds.length) {
        return done('Verification unavailable', 'Verification is not set up yet. Please contact a member of staff.', 0xed4245);
      }
      if (state.quarantine?.[i.user.id]) {
        return done('Verification unavailable', 'You are currently quarantined. Please wait for a member of staff.', 0xed4245);
      }

      const guild = i.guild;
      const member = await guild.members.fetch(i.user.id);
      if (wcfg.verifiedRoleIds.every((id) => member.roles.cache.has(id))) {
        return done('Already verified', 'You are already verified.', 0x2ecc71);
      }

      const myTop = guild.members.me.roles.highest.position;
      const give = wcfg.verifiedRoleIds
        .map((id) => guild.roles.cache.get(id))
        .filter((r) => r && !r.managed && r.position < myTop);
      if (!give.length) {
        console.error('[verify panel] VERIFIED_ROLE_IDS are missing or above the bot role');
        return done('Verification failed', 'I could not give you the verified role. Please contact a member of staff.', 0xed4245);
      }

      // roles the bot cannot remove (managed / above the bot) are kept
      const keep = member.roles.cache
        .filter((r) => r.id !== guild.id && (r.managed || r.position >= myTop))
        .map((r) => r.id);
      await member.roles.set([...new Set([...keep, ...give.map((r) => r.id)])], 'Verified via the verification panel');

      console.log(`[verify panel] ${i.user.tag} (${i.user.id}) verified`);
      return done('You are verified', `Welcome to **${cfg.serverName}**! You now have access to the server.`, 0x2ecc71);
    } catch (err) {
      console.error('[verify panel]', err);
      if (i.deferred) {
        done('Verification failed', 'Something went wrong. Please try again or contact a member of staff.', 0xed4245).catch(() => {});
      }
    }
  });

  console.log(
    `[welcome] channel=${wcfg.welcomeChannelId || 'off'} joinRoles=${wcfg.joinRoleIds.length} verifiedRoles=${wcfg.verifiedRoleIds.length}`,
  );
}

/* ================================================================== */
/* GAMES + CURRENCY                                                   */
/* ================================================================== */

/**
 * GAMES + CURRENCY
 *
 * Currency : /balance /hourly /deposit /withdraw /pay /rob /hack /leaderboard /job /work
 *            /economy add|remove|set   (Administrator or ECONOMY_ADMIN_ROLE_IDS)
 * Games    : counting channel, /blackjack, /rps (Rock Paper Scissors vs a friend, optional bet)
 *
 * .env (all optional except the channels you want to use):
 *   COUNTING_CHANNEL_ID=        channel for the counting game
 *   COUNT_ADMIN_ROLE_IDS=       roles that can use /count-set (management always can)
 *   BLACKJACK_CHANNEL_ID=       /blackjack only works here (blank = anywhere)
 *   CURRENCY_SYMBOL=$
 *   STARTING_BALANCE=0
 *   HOURLY_DEFAULT_REWARD=100   hourly amount for people without a reward role (0 = nothing)
 *   HOURLY_ROLE_REWARDS=roleid:500,roleid:1000   highest matching role wins
 *   ROB_COOLDOWN_MINUTES=60
 *   ROB_SUCCESS_CHANCE=45       percent
 *   BLACKJACK_MIN_BET=10
 *   BLACKJACK_MAX_BET=0         0 = no limit
 *   ECONOMY_ADMIN_ROLE_IDS=     roles that can use /economy (Administrator always can)
 *   HACK_COOLDOWN_MINUTES=120   time between /hack attempts
 *   HACK_PROTECTION_HOURS=3     how long someone cannot be hacked after a successful hack on them
 *   HACK_MAX_STEAL=0            most money one hack can take (0 = no limit)
 *   JOB_COOLDOWN_MINUTES=60     time between /work shifts
 *   JOB_SWITCH_HOURS=6          how long before someone can change jobs again
 *   JOB_PAY_POLICE=250-500      pay range per job (min-max). Also: JOB_PAY_FIREFIGHTER, JOB_PAY_PARAMEDIC,
 *                               JOB_PAY_MECHANIC, JOB_PAY_TAXI, JOB_PAY_DISPATCHER
 *
 * Money is saved in data/state.json together with the rest of the bot data.
 */
function setupGames(ctx) {
  const ids = (v) => [...new Set(String(v ?? '').match(/\d{17,20}/g) || [])];
  const num = (k, d) => {
    const raw = env(k);
    const n = Number(raw);
    return raw !== '' && Number.isFinite(n) ? n : d;
  };
  function parseRoleRewards(v) {
    return String(v || '')
      .split(',')
      .map((s) => s.trim().match(/(\d{17,20})\D+(\d+)/))
      .filter(Boolean)
      .map((m) => ({ roleId: m[1], amount: Number(m[2]) }));
  }

  const gcfg = {
    countingChannelId: env('COUNTING_CHANNEL_ID'),
    blackjackChannelId: env('BLACKJACK_CHANNEL_ID'),
    symbol: env('CURRENCY_SYMBOL') || '$',
    startingBalance: Math.max(0, num('STARTING_BALANCE', 0)),
    hourlyDefault: Math.max(0, num('HOURLY_DEFAULT_REWARD', 100)),
    hourlyRoles: parseRoleRewards(env('HOURLY_ROLE_REWARDS')),
    robCooldownMs: Math.max(1, num('ROB_COOLDOWN_MINUTES', 60)) * 60_000,
    robChance: Math.min(95, Math.max(5, num('ROB_SUCCESS_CHANCE', 45))) / 100,
    bjMinBet: Math.max(1, num('BLACKJACK_MIN_BET', 10)),
    bjMaxBet: Math.max(0, num('BLACKJACK_MAX_BET', 0)),
    ecoAdminRoleIds: ids(process.env.ECONOMY_ADMIN_ROLE_IDS),
    hackCooldownMs: Math.max(1, num('HACK_COOLDOWN_MINUTES', 120)) * 60_000,
    hackShieldMs: Math.max(0, num('HACK_PROTECTION_HOURS', 3)) * 3_600_000,
    hackMaxSteal: Math.max(0, num('HACK_MAX_STEAL', 0)),
    workCooldownMs: Math.max(1, num('JOB_COOLDOWN_MINUTES', 60)) * 60_000,
    jobSwitchMs: Math.max(0, num('JOB_SWITCH_HOURS', 6)) * 3_600_000,
  };

  const HOUR = 3_600_000;
  const ROB_MIN_WALLET = 200; // robber needs this much (to pay a fine if caught)
  const ROB_MIN_TARGET = 100; // target needs this much to be worth robbing
  const GREEN = 0x2ecc71;
  const RED = 0xed4245;
  const YELLOW = 0xf1c40f;

  /* ---------------- data ---------------- */

  const eco = () => (state.economy ||= { users: {} });
  const acct = (id) => {
    const users = eco().users;
    const a = (users[id] ||= { wallet: gcfg.startingBalance, bank: 0 });
    a.lastHourly ||= 0;
    a.lastRob ||= 0;
    a.lastHack ||= 0;
    return a;
  };
  const money = (n) => `${gcfg.symbol}${Math.floor(Number(n) || 0).toLocaleString('en-US')}`;
  const counting = () => (state.counting ||= { count: 0, lastUserId: null, high: 0 });
  const rand = (min, max) => min + Math.random() * (max - min);

  // "500", "1,500", "2k", "1.5m", "half", "all"
  function parseAmount(raw, max) {
    const s = String(raw ?? '').trim().toLowerCase().replace(/[,_\s$]/g, '');
    if (s === 'all' || s === 'max') return max;
    if (s === 'half') return Math.floor(max / 2);
    const m = s.match(/^(\d+(?:\.\d+)?)(k|m)?$/);
    if (!m) return NaN;
    return Math.floor(Number(m[1]) * (m[2] === 'k' ? 1e3 : m[2] === 'm' ? 1e6 : 1));
  }

  function hourlyFor(member) {
    let best = { amount: gcfg.hourlyDefault, roleId: null };
    for (const r of gcfg.hourlyRoles) {
      if (member?.roles.cache.has(r.roleId) && r.amount > best.amount) best = r;
    }
    return best;
  }

  const isEcoAdmin = (member) =>
    member?.permissions.has(PermissionFlagsBits.Administrator) ||
    gcfg.ecoAdminRoleIds.some((id) => member.roles.cache.has(id));

  /* ---------------- UI ---------------- */

  function gcard(title, body, color = cfg.color) {
    return new ContainerBuilder()
      .setAccentColor(color)
      .addTextDisplayComponents(text(`## ${title}\n${body}`))
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(footerLine(Date.now()));
  }
  const send = (i, title, body, { color = cfg.color, eph = false, ping = [] } = {}) =>
    i.reply({
      components: [gcard(title, body, color)],
      flags: eph ? V2 | EPHEMERAL : V2,
      allowedMentions: { parse: [], users: ping },
    });
  const fail = (i, body) => send(i, 'Not Possible', `> ${body}`, { color: RED, eph: true });

  /* ---------------- slash commands ---------------- */

  const amountOpt = (o, desc = 'Amount (e.g. 500, 2k, half, all)') =>
    o.setName('amount').setDescription(desc).setRequired(true).setMaxLength(20);

  commands.push(
    new SlashCommandBuilder()
      .setName('balance')
      .setDescription('Check your (or someone else\'s) balance')
      .addUserOption((o) => o.setName('member').setDescription('Member to check'))
      .toJSON(),
    new SlashCommandBuilder().setName('hourly').setDescription('Claim your hourly reward').toJSON(),
    new SlashCommandBuilder()
      .setName('deposit')
      .setDescription('Move money from your wallet into your bank (the bank cannot be robbed)')
      .addStringOption((o) => amountOpt(o))
      .toJSON(),
    new SlashCommandBuilder()
      .setName('withdraw')
      .setDescription('Move money from your bank into your wallet')
      .addStringOption((o) => amountOpt(o))
      .toJSON(),
    new SlashCommandBuilder()
      .setName('pay')
      .setDescription('Give money to another member')
      .addUserOption((o) => o.setName('member').setDescription('Who to pay').setRequired(true))
      .addStringOption((o) => amountOpt(o))
      .toJSON(),
    new SlashCommandBuilder()
      .setName('rob')
      .setDescription('Try to rob someone\'s wallet')
      .addUserOption((o) => o.setName('member').setDescription('Who to rob').setRequired(true))
      .toJSON(),
    new SlashCommandBuilder().setName('leaderboard').setDescription('The richest members').toJSON(),
    new SlashCommandBuilder()
      .setName('economy')
      .setDescription('Manage member balances (admins only)')
      .addSubcommand((s) =>
        s
          .setName('add')
          .setDescription('Add money to a member')
          .addUserOption((o) => o.setName('member').setDescription('Member').setRequired(true))
          .addIntegerOption((o) => o.setName('amount').setDescription('Amount').setRequired(true).setMinValue(1))
          .addStringOption((o) =>
            o.setName('where').setDescription('Wallet or bank (default: wallet)').addChoices(
              { name: 'Wallet', value: 'wallet' },
              { name: 'Bank', value: 'bank' },
            ),
          ),
      )
      .addSubcommand((s) =>
        s
          .setName('remove')
          .setDescription('Remove money from a member')
          .addUserOption((o) => o.setName('member').setDescription('Member').setRequired(true))
          .addIntegerOption((o) => o.setName('amount').setDescription('Amount').setRequired(true).setMinValue(1))
          .addStringOption((o) =>
            o.setName('where').setDescription('Wallet or bank (default: wallet)').addChoices(
              { name: 'Wallet', value: 'wallet' },
              { name: 'Bank', value: 'bank' },
            ),
          ),
      )
      .addSubcommand((s) =>
        s
          .setName('set')
          .setDescription('Set a member\'s balance to an exact amount')
          .addUserOption((o) => o.setName('member').setDescription('Member').setRequired(true))
          .addIntegerOption((o) => o.setName('amount').setDescription('Amount').setRequired(true).setMinValue(0))
          .addStringOption((o) =>
            o.setName('where').setDescription('Wallet or bank (default: wallet)').addChoices(
              { name: 'Wallet', value: 'wallet' },
              { name: 'Bank', value: 'bank' },
            ),
          ),
      )
      .toJSON(),
    new SlashCommandBuilder()
      .setName('blackjack')
      .setDescription('Play blackjack for money')
      .addStringOption((o) => o.setName('bet').setDescription('Your bet (e.g. 100, 1k, half, all)').setRequired(true).setMaxLength(20))
      .toJSON(),
    new SlashCommandBuilder()
      .setName('hack')
      .setDescription('Try to hack into someone\'s bank account (3 hard stages)')
      .addUserOption((o) => o.setName('member').setDescription('Whose bank to hack').setRequired(true))
      .toJSON(),
    new SlashCommandBuilder()
      .setName('job')
      .setDescription('Jobs: see them, apply for one, or quit')
      .addSubcommand((s) => s.setName('list').setDescription('See every job and what it pays'))
      .addSubcommand((s) =>
        s
          .setName('apply')
          .setDescription('Pick your job')
          .addStringOption((o) =>
            o
              .setName('job')
              .setDescription('The job you want')
              .setRequired(true)
              .addChoices(
                { name: 'Police Officer', value: 'police' },
                { name: 'Firefighter', value: 'firefighter' },
                { name: 'Paramedic', value: 'paramedic' },
                { name: 'Mechanic', value: 'mechanic' },
                { name: 'Taxi Driver', value: 'taxi' },
                { name: 'Dispatcher', value: 'dispatcher' },
              ),
          ),
      )
      .addSubcommand((s) => s.setName('quit').setDescription('Quit your job'))
      .toJSON(),
    new SlashCommandBuilder().setName('work').setDescription('Work a shift at your job').toJSON(),
    new SlashCommandBuilder()
      .setName('rps')
      .setDescription('Challenge someone to Rock Paper Scissors')
      .addUserOption((o) => o.setName('opponent').setDescription('Who to challenge').setRequired(true))
      .addStringOption((o) => o.setName('bet').setDescription('Optional bet (e.g. 100, 1k)').setMaxLength(20))
      .toJSON(),
  );

  /* ---------------- currency commands ---------------- */

  async function handleBalance(i) {
    const user = i.options.getUser('member') || i.user;
    if (user.bot) return fail(i, 'Bots do not have a balance.');
    const a = acct(user.id);
    const lines = [
      `> **Wallet:** ${money(a.wallet)}`,
      `> **Bank:** ${money(a.bank)}`,
      `> **Net Worth:** ${money(a.wallet + a.bank)}`,
    ];
    if (a.job && JOBS[a.job]) lines.push(`> **Job:** ${JOBS[a.job].name}`);
    if (user.id === i.user.id) {
      const next = a.lastHourly + HOUR;
      lines.push(`> **Hourly Reward:** ${Date.now() >= next ? 'Ready to claim' : `ready <t:${unix(next)}:R>`}`);
    }
    return send(i, `${clean(user.username, 32)}'s Balance`, lines.join('\n'));
  }

  async function handleHourly(i) {
    const a = acct(i.user.id);
    const next = a.lastHourly + HOUR;
    if (Date.now() < next) return fail(i, `You already claimed your hourly reward. You can claim again <t:${unix(next)}:R>.`);
    const r = hourlyFor(i.member);
    if (!r.amount) return fail(i, 'Your roles do not have an hourly reward.');
    a.wallet += r.amount;
    a.lastHourly = Date.now();
    save();
    return send(
      i,
      'Hourly Reward Claimed',
      `> You received **${money(r.amount)}**${r.roleId ? ` for having <@&${r.roleId}>` : ''}.\n` +
        `> **Wallet:** ${money(a.wallet)}\n` +
        `> Next claim <t:${unix(a.lastHourly + HOUR)}:R>.`,
      { color: GREEN },
    );
  }

  async function handleMove(i, toBank) {
    const a = acct(i.user.id);
    const from = toBank ? 'wallet' : 'bank';
    const amt = parseAmount(i.options.getString('amount', true), a[from]);
    if (!Number.isFinite(amt) || amt <= 0) return fail(i, 'Enter a valid amount, for example `500`, `2k`, `half` or `all`.');
    if (amt > a[from]) return fail(i, `You only have **${money(a[from])}** in your ${from}.`);
    a[from] -= amt;
    a[toBank ? 'bank' : 'wallet'] += amt;
    save();
    return send(
      i,
      toBank ? 'Deposit Complete' : 'Withdrawal Complete',
      `> You ${toBank ? 'deposited' : 'withdrew'} **${money(amt)}**.\n> **Wallet:** ${money(a.wallet)}\n> **Bank:** ${money(a.bank)}`,
      { color: GREEN },
    );
  }

  async function handlePay(i) {
    const target = i.options.getUser('member', true);
    if (target.bot || target.id === i.user.id) return fail(i, 'You cannot pay that user.');
    const a = acct(i.user.id);
    const amt = parseAmount(i.options.getString('amount', true), a.wallet);
    if (!Number.isFinite(amt) || amt <= 0) return fail(i, 'Enter a valid amount, for example `500` or `2k`.');
    if (amt > a.wallet) return fail(i, `You only have **${money(a.wallet)}** in your wallet.`);
    const t = acct(target.id);
    a.wallet -= amt;
    t.wallet += amt;
    save();
    return send(i, 'Payment Sent', `> <@${i.user.id}> paid <@${target.id}> **${money(amt)}**.`, {
      color: GREEN,
      ping: [target.id],
    });
  }

  async function handleRob(i) {
    const target = i.options.getUser('member', true);
    if (target.bot || target.id === i.user.id) return fail(i, 'You cannot rob that user.');
    const a = acct(i.user.id);
    const t = acct(target.id);
    const next = a.lastRob + gcfg.robCooldownMs;
    if (Date.now() < next) return fail(i, `You need to lay low for a while. You can rob again <t:${unix(next)}:R>.`);
    if (a.wallet < ROB_MIN_WALLET) return fail(i, `You need at least **${money(ROB_MIN_WALLET)}** in your wallet to attempt a robbery.`);
    if (t.wallet < ROB_MIN_TARGET) return fail(i, `<@${target.id}> does not have enough in their wallet to be worth robbing.`);

    a.lastRob = Date.now();
    if (Math.random() < gcfg.robChance) {
      const stolen = Math.max(1, Math.floor(t.wallet * rand(0.1, 0.35)));
      t.wallet -= stolen;
      a.wallet += stolen;
      save();
      return send(i, 'Robbery Successful', `> <@${i.user.id}> robbed <@${target.id}> and got away with **${money(stolen)}**!`, {
        color: GREEN,
        ping: [target.id],
      });
    }
    const fine = Math.max(1, Math.floor(a.wallet * rand(0.1, 0.25)));
    a.wallet -= fine;
    t.wallet += fine;
    save();
    return send(
      i,
      'Robbery Failed',
      `> <@${i.user.id}> was caught trying to rob <@${target.id}> and had to pay them **${money(fine)}**.`,
      { color: RED, ping: [target.id] },
    );
  }

  async function handleLeaderboard(i) {
    const rows = Object.entries(eco().users)
      .map(([id, a]) => ({ id, total: (a.wallet || 0) + (a.bank || 0) }))
      .filter((r) => r.total > 0)
      .sort((x, y) => y.total - x.total);
    const top = rows.slice(0, 10);
    const body = top.length
      ? top.map((r, n) => `> **${n + 1}.** <@${r.id}> · ${money(r.total)}`).join('\n')
      : '> Nobody has any money yet. Use `/hourly` to get started.';
    const mine = rows.findIndex((r) => r.id === i.user.id);
    return send(i, 'Richest Members', `${body}${mine >= 0 ? `\n\n-# Your rank: #${mine + 1}` : ''}`);
  }

  async function handleEconomy(i) {
    if (!isEcoAdmin(i.member)) return fail(i, 'Only administrators can manage balances.');
    const sub = i.options.getSubcommand();
    const target = i.options.getUser('member', true);
    if (target.bot) return fail(i, 'Bots do not have a balance.');
    const amt = i.options.getInteger('amount', true);
    const where = i.options.getString('where') || 'wallet';
    const t = acct(target.id);
    const before = t[where];
    if (sub === 'add') t[where] += amt;
    else if (sub === 'remove') t[where] = Math.max(0, t[where] - amt);
    else t[where] = amt;
    save();
    console.log(`[economy] ${i.user.tag} ${sub} ${amt} ${where} for ${target.id} (${before} -> ${t[where]})`);
    ctx.logEvent?.(
      'Balance Changed',
      [
        `> **Member:** <@${target.id}>`,
        `> **By:** <@${i.user.id}>`,
        `> **${where === 'bank' ? 'Bank' : 'Wallet'}:** ${money(before)} → ${money(t[where])}`,
      ],
      cfg.color,
    );
    return send(
      i,
      'Balance Updated',
      `> <@${target.id}>'s ${where} changed from **${money(before)}** to **${money(t[where])}**.`,
      { color: GREEN, eph: true },
    );
  }

  /* ---------------- counting ---------------- */

  // /count-set: high ranks set the current number, counting carries on from the next one
  const countAdminRoleIds = ids(process.env.COUNT_ADMIN_ROLE_IDS);
  const canSetCount = (m) => Boolean(m) && (isMgmt(m) || countAdminRoleIds.some((id) => m.roles.cache.has(id)));

  commands.push(
    new SlashCommandBuilder()
      .setName('count-set')
      .setDescription('Set the current counting number (high ranks)')
      .addIntegerOption((o) =>
        o.setName('number').setDescription('The last number counted. The next person types this + 1').setRequired(true).setMinValue(0).setMaxValue(1_000_000_000),
      )
      .toJSON(),
  );

  client.on('interactionCreate', async (i) => {
    try {
      if (!i.isChatInputCommand() || i.commandName !== 'count-set') return;
      if (!canSetCount(i.member)) return i.reply({ content: 'Only high ranks can set the count.', flags: EPHEMERAL });
      if (!gcfg.countingChannelId) return i.reply({ content: 'COUNTING_CHANNEL_ID is not set in .env.', flags: EPHEMERAL });

      const n = i.options.getInteger('number', true);
      const c = counting();
      const before = c.count;
      c.count = n;
      c.lastUserId = null; // anyone can type the next number, including the person who set it
      if (n > c.high) c.high = n;
      save();
      console.log(`[counting] ${i.user.tag} set the count ${before} -> ${n}`);

      const ch = await client.channels.fetch(gcfg.countingChannelId).catch(() => null);
      await ch
        ?.send({
          components: [note('Count Set', `<@${i.user.id}> set the count to **${n}**.\n> The next number is **${n + 1}**.`, GREEN)],
          flags: V2,
          allowedMentions: { parse: [] },
        })
        .catch(() => {});
      return i.reply({ content: `The count is now **${n}** (was ${before}). The next number is **${n + 1}**.`, flags: EPHEMERAL });
    } catch (err) {
      console.error('[count-set]', err);
      if (i.isRepliable() && !i.replied && !i.deferred) i.reply({ content: 'Something went wrong. Check the bot console.', flags: EPHEMERAL }).catch(() => {});
    }
  });

  client.on('messageCreate', async (m) => {
    try {
      if (!gcfg.countingChannelId || m.channelId !== gcfg.countingChannelId || m.author.bot || !m.guild) return;
      const raw = m.content.trim();
      if (!/^\d+$/.test(raw)) return; // normal chat is ignored
      const n = Number(raw);
      const c = counting();

      let reason = null;
      if (m.author.id === c.lastUserId) reason = `<@${m.author.id}> counted twice in a row`;
      else if (n !== c.count + 1) reason = `<@${m.author.id}> said **${n}**, but the next number was **${c.count + 1}**`;

      if (reason) {
        const reached = c.count;
        c.count = 0;
        c.lastUserId = null;
        save();
        m.react('❌').catch(() => {});
        return m.channel.send({
          components: [
            note(
              'Count Ruined',
              `${reason}. The count reached **${reached}**.\n> Start again from **1**. Highest count: **${c.high}**.`,
              RED,
            ),
          ],
          flags: V2,
          allowedMentions: { parse: [] },
        });
      }

      c.count = n;
      c.lastUserId = m.author.id;
      if (n > c.high) c.high = n;
      save();
      m.react('✅').catch(() => {});
    } catch (err) {
      console.error('[counting]', err.message);
    }
  });

  /* ---------------- blackjack ---------------- */

  const SUITS = ['♠', '♥', '♦', '♣'];
  const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  const bjGames = new Map(); // userId -> game

  function newDeck() {
    const d = [];
    for (const s of SUITS) for (const r of RANKS) d.push({ r, s });
    for (let k = d.length - 1; k > 0; k--) {
      const j = Math.floor(Math.random() * (k + 1));
      [d[k], d[j]] = [d[j], d[k]];
    }
    return d;
  }
  function handValue(hand) {
    let total = 0;
    let aces = 0;
    for (const c of hand) {
      if (c.r === 'A') {
        total += 11;
        aces++;
      } else if (['J', 'Q', 'K'].includes(c.r)) total += 10;
      else total += Number(c.r);
    }
    while (total > 21 && aces) {
      total -= 10;
      aces--;
    }
    return total;
  }
  const showHand = (hand) => hand.map((c) => `\`${c.r}${c.s}\``).join(' ');

  function bjCard(g, result) {
    const done = Boolean(result);
    const body = [
      `-# <@${g.userId}>'s game`,
      `> **Bet:** ${money(g.bet)}`,
      '',
      `**Your Hand (${handValue(g.player)})**`,
      showHand(g.player),
      '',
      `**Dealer's Hand${done ? ` (${handValue(g.dealer)})` : ''}**`,
      done ? showHand(g.dealer) : `${showHand([g.dealer[0]])} \`??\``,
    ].join('\n');

    const c = new ContainerBuilder().setAccentColor(result?.color ?? cfg.color).addTextDisplayComponents(text(`## Blackjack\n${body}`));
    if (result) c.addSeparatorComponents(divider()).addTextDisplayComponents(text(`### ${result.title}\n> ${result.text}`));
    const canDouble = !done && g.player.length === 2 && acct(g.userId).wallet >= g.bet;
    c.addSeparatorComponents(divider()).addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`bj_hit_${g.userId}`).setLabel('Hit').setStyle(ButtonStyle.Primary).setDisabled(done),
        new ButtonBuilder().setCustomId(`bj_stand_${g.userId}`).setLabel('Stand').setStyle(ButtonStyle.Secondary).setDisabled(done),
        new ButtonBuilder().setCustomId(`bj_double_${g.userId}`).setLabel('Double Down').setStyle(ButtonStyle.Success).setDisabled(!canDouble),
      ),
    );
    c.addTextDisplayComponents(footerLine(Date.now()));
    return [c];
  }

  function bjFinish(g, outcome, why) {
    clearTimeout(g.timer);
    if (bjGames.get(g.userId) === g) bjGames.delete(g.userId);
    const a = acct(g.userId);
    const payout =
      outcome === 'blackjack' ? g.bet + Math.floor(g.bet * 1.5) : outcome === 'win' ? g.bet * 2 : outcome === 'push' ? g.bet : 0;
    a.wallet += payout;
    save();
    const net = payout - g.bet;
    const titles = { win: 'You Win', blackjack: 'Blackjack!', lose: 'You Lose', push: 'Push' };
    const colors = { win: GREEN, blackjack: GREEN, lose: RED, push: YELLOW };
    const money1 = net > 0 ? `You won **${money(net)}**.` : net < 0 ? `You lost **${money(g.bet)}**.` : 'Your bet was returned.';
    return { title: titles[outcome], color: colors[outcome], text: `${why} ${money1}\n> **Wallet:** ${money(a.wallet)}` };
  }

  function bjSettle(g, prefix = '') {
    const p = handValue(g.player);
    if (p > 21) return bjFinish(g, 'lose', `${prefix}Bust! You went over 21.`);
    while (handValue(g.dealer) < 17) g.dealer.push(g.deck.pop());
    const d = handValue(g.dealer);
    if (d > 21) return bjFinish(g, 'win', `${prefix}The dealer busted with ${d}.`);
    if (p > d) return bjFinish(g, 'win', `${prefix}${p} beats the dealer's ${d}.`);
    if (p < d) return bjFinish(g, 'lose', `${prefix}The dealer's ${d} beats your ${p}.`);
    return bjFinish(g, 'push', `${prefix}You both have ${p}.`);
  }

  function bjArm(g) {
    clearTimeout(g.timer);
    g.timer = setTimeout(async () => {
      if (bjGames.get(g.userId) !== g) return;
      const result = bjSettle(g, 'You took too long, so you stood automatically. ');
      try {
        const ch = await client.channels.fetch(g.channelId);
        const msg = await ch.messages.fetch(g.messageId);
        await msg.edit({ components: bjCard(g, result), flags: V2, allowedMentions: { parse: [] } });
      } catch (err) {
        console.error('[blackjack timeout]', err.message);
      }
    }, 120_000);
  }

  async function handleBlackjack(i) {
    if (gcfg.blackjackChannelId && i.channelId !== gcfg.blackjackChannelId) {
      return fail(i, `Blackjack can only be played in <#${gcfg.blackjackChannelId}>.`);
    }
    if (bjGames.has(i.user.id)) return fail(i, 'You already have a blackjack game running. Finish it first.');
    const a = acct(i.user.id);
    const bet = parseAmount(i.options.getString('bet', true), a.wallet);
    if (!Number.isFinite(bet) || bet <= 0) return fail(i, 'Enter a valid bet, for example `100`, `1k`, `half` or `all`.');
    if (bet < gcfg.bjMinBet) return fail(i, `The minimum bet is **${money(gcfg.bjMinBet)}**.`);
    if (gcfg.bjMaxBet && bet > gcfg.bjMaxBet) return fail(i, `The maximum bet is **${money(gcfg.bjMaxBet)}**.`);
    if (bet > a.wallet) return fail(i, `You only have **${money(a.wallet)}** in your wallet.`);

    a.wallet -= bet;
    save();
    const g = { userId: i.user.id, bet, deck: newDeck(), player: [], dealer: [], channelId: i.channelId, messageId: null, timer: null };
    g.player.push(g.deck.pop());
    g.dealer.push(g.deck.pop());
    g.player.push(g.deck.pop());
    g.dealer.push(g.deck.pop());

    let result = null;
    const pBJ = handValue(g.player) === 21;
    const dBJ = handValue(g.dealer) === 21;
    if (pBJ && dBJ) result = bjFinish(g, 'push', 'You and the dealer both have blackjack.');
    else if (pBJ) result = bjFinish(g, 'blackjack', 'Natural blackjack!');
    else if (dBJ) result = bjFinish(g, 'lose', 'The dealer has blackjack.');
    else {
      bjGames.set(i.user.id, g);
      bjArm(g);
    }

    await i.reply({ components: bjCard(g, result), flags: V2, allowedMentions: { parse: [] } });
    if (!result) g.messageId = (await i.fetchReply()).id;
  }

  async function handleBlackjackButton(i) {
    const [, action, uid] = i.customId.split('_');
    if (i.user.id !== uid) return fail(i, 'This is not your game. Start your own with `/blackjack`.');
    const g = bjGames.get(uid);
    if (!g || (g.messageId && g.messageId !== i.message.id)) return fail(i, 'This game has already ended.');

    let result = null;
    if (action === 'hit') {
      g.player.push(g.deck.pop());
      const v = handValue(g.player);
      if (v > 21) result = bjFinish(g, 'lose', 'Bust! You went over 21.');
      else if (v === 21) result = bjSettle(g);
      else bjArm(g);
    } else if (action === 'stand') {
      result = bjSettle(g);
    } else if (action === 'double') {
      const a = acct(uid);
      if (g.player.length !== 2) return fail(i, 'You can only double down on your first two cards.');
      if (a.wallet < g.bet) return fail(i, `You need **${money(g.bet)}** in your wallet to double down.`);
      a.wallet -= g.bet;
      g.bet *= 2;
      save();
      g.player.push(g.deck.pop());
      result = bjSettle(g);
    }
    return i.update({ components: bjCard(g, result), flags: V2, allowedMentions: { parse: [] } });
  }

  /* ---------------- rock paper scissors ---------------- */

  const MOVES = { rock: 'Rock', paper: 'Paper', scissors: 'Scissors' };
  const BEATS = { rock: 'scissors', paper: 'rock', scissors: 'paper' };
  const rpsGames = new Map(); // gameId -> game

  function rpsCard(g, result) {
    const betLine = `> **Bet:** ${g.bet ? money(g.bet) : 'None (friendly game)'}`;
    const c = new ContainerBuilder().setAccentColor(result?.color ?? cfg.color);
    let rows = null;

    if (result) {
      c.addTextDisplayComponents(text(`## Rock Paper Scissors\n${betLine}\n${result.text}`));
    } else if (g.stage === 'invite') {
      c.addTextDisplayComponents(
        text(
          `## Rock Paper Scissors\n> <@${g.a}> has challenged <@${g.b}>!\n${betLine}\n` +
            `> <@${g.b}>, do you accept? This challenge expires <t:${unix(g.expires)}:R>.`,
        ),
      );
      rows = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`rps_accept_${g.id}`).setLabel('Accept').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`rps_decline_${g.id}`).setLabel('Decline').setStyle(ButtonStyle.Danger),
      );
    } else {
      const status = (uid) => (g.picks[uid] ? 'Ready' : 'Choosing...');
      c.addTextDisplayComponents(
        text(
          `## Rock Paper Scissors\n${betLine}\n> <@${g.a}>: ${status(g.a)}\n> <@${g.b}>: ${status(g.b)}\n` +
            `> Both players, pick your move below. Time runs out <t:${unix(g.expires)}:R>.`,
        ),
      );
      rows = new ActionRowBuilder().addComponents(
        ...Object.entries(MOVES).map(([key, label]) =>
          new ButtonBuilder().setCustomId(`rps_pick_${g.id}_${key}`).setLabel(label).setStyle(ButtonStyle.Secondary),
        ),
      );
    }
    if (rows) c.addSeparatorComponents(divider()).addActionRowComponents(rows);
    c.addSeparatorComponents(divider()).addTextDisplayComponents(footerLine(Date.now()));
    return [c];
  }

  function rpsEnd(g, result) {
    clearTimeout(g.timer);
    rpsGames.delete(g.id);
    return result;
  }

  function rpsArm(g, ms) {
    clearTimeout(g.timer);
    g.expires = Date.now() + ms;
    g.timer = setTimeout(async () => {
      if (rpsGames.get(g.id) !== g) return;
      let result;
      if (g.stage === 'invite') {
        result = { color: 0x2b2d31, text: `> <@${g.b}> did not respond, so the challenge expired.` };
      } else {
        if (g.bet) {
          acct(g.a).wallet += g.bet;
          acct(g.b).wallet += g.bet;
          save();
        }
        const slow = [g.a, g.b].filter((u) => !g.picks[u]).map((u) => `<@${u}>`).join(' and ');
        result = { color: 0x2b2d31, text: `> ${slow} did not pick in time, so the game was cancelled.${g.bet ? ' Both bets were returned.' : ''}` };
      }
      rpsEnd(g, result);
      try {
        const ch = await client.channels.fetch(g.channelId);
        const msg = await ch.messages.fetch(g.messageId);
        await msg.edit({ components: rpsCard(g, result), flags: V2, allowedMentions: { parse: [] } });
      } catch (err) {
        console.error('[rps timeout]', err.message);
      }
    }, ms);
  }

  async function handleRps(i) {
    const opp = i.options.getUser('opponent', true);
    if (opp.bot || opp.id === i.user.id) return fail(i, 'Pick a real member to challenge.');
    let bet = 0;
    const raw = i.options.getString('bet');
    if (raw) {
      const a = acct(i.user.id);
      bet = parseAmount(raw, a.wallet);
      if (!Number.isFinite(bet) || bet <= 0) return fail(i, 'Enter a valid bet, for example `100` or `1k`.');
      if (bet > a.wallet) return fail(i, `You only have **${money(a.wallet)}** in your wallet.`);
      if (acct(opp.id).wallet < bet) return fail(i, `<@${opp.id}> does not have **${money(bet)}** in their wallet.`);
    }
    const g = { id: randomBytes(4).toString('hex'), a: i.user.id, b: opp.id, bet, picks: {}, stage: 'invite', channelId: i.channelId, messageId: null };
    rpsGames.set(g.id, g);
    rpsArm(g, 60_000);
    await i.reply({ components: rpsCard(g), flags: V2, allowedMentions: { parse: [], users: [opp.id] } });
    g.messageId = (await i.fetchReply()).id;
  }

  async function handleRpsButton(i) {
    const [, action, gid, move] = i.customId.split('_');
    const g = rpsGames.get(gid);
    if (!g) return fail(i, 'This game has already ended.');

    if (action === 'accept' || action === 'decline') {
      if (g.stage !== 'invite') return fail(i, 'This challenge was already answered.');
      if (action === 'decline') {
        if (i.user.id !== g.b && i.user.id !== g.a) return fail(i, 'This challenge is not for you.');
        const result = rpsEnd(g, {
          color: 0x2b2d31,
          text: i.user.id === g.a ? `> <@${g.a}> cancelled the challenge.` : `> <@${g.b}> declined the challenge.`,
        });
        return i.update({ components: rpsCard(g, result), flags: V2, allowedMentions: { parse: [] } });
      }
      if (i.user.id !== g.b) return fail(i, 'Only the challenged member can accept.');
      if (g.bet) {
        if (acct(g.a).wallet < g.bet) return fail(i, `<@${g.a}> no longer has **${money(g.bet)}** in their wallet.`);
        if (acct(g.b).wallet < g.bet) return fail(i, `You need **${money(g.bet)}** in your wallet to accept.`);
        acct(g.a).wallet -= g.bet;
        acct(g.b).wallet -= g.bet;
        save();
      }
      g.stage = 'playing';
      rpsArm(g, 60_000);
      return i.update({ components: rpsCard(g), flags: V2, allowedMentions: { parse: [] } });
    }

    if (action === 'pick') {
      if (g.stage !== 'playing') return fail(i, 'The game has not started yet.');
      if (i.user.id !== g.a && i.user.id !== g.b) return fail(i, 'You are not in this game.');
      if (g.picks[i.user.id]) return fail(i, 'You already picked your move.');
      if (!MOVES[move]) return fail(i, 'Unknown move.');
      g.picks[i.user.id] = move;

      if (!g.picks[g.a] || !g.picks[g.b]) {
        await i.update({ components: rpsCard(g), flags: V2, allowedMentions: { parse: [] } });
        return i.followUp({ content: `You picked **${MOVES[move]}**.`, flags: EPHEMERAL });
      }

      const pa = g.picks[g.a];
      const pb = g.picks[g.b];
      const lines = [`> <@${g.a}> picked **${MOVES[pa]}**`, `> <@${g.b}> picked **${MOVES[pb]}**`];
      let color = YELLOW;
      if (pa === pb) {
        lines.push(`> **It's a tie!**${g.bet ? ' Both bets were returned.' : ''}`);
        if (g.bet) {
          acct(g.a).wallet += g.bet;
          acct(g.b).wallet += g.bet;
        }
      } else {
        const winner = BEATS[pa] === pb ? g.a : g.b;
        color = GREEN;
        lines.push(`> **<@${winner}> wins!**${g.bet ? ` They take the pot of **${money(g.bet * 2)}**.` : ''}`);
        if (g.bet) acct(winner).wallet += g.bet * 2;
      }
      save();
      const result = rpsEnd(g, { color, text: lines.join('\n') });
      return i.update({ components: rpsCard(g, result), flags: V2, allowedMentions: { parse: [] } });
    }
  }

  /* ---------------- hacking (/hack) ---------------- */
  /*
   * Three timed stages, played privately by the hacker:
   *   1. Firewall  - memorise a 5 digit code, then type it on a keypad after it disappears
   *   2. Password  - crack a 1-100 PIN in 7 guesses (higher / lower hints)
   *   3. Decrypt   - unscramble a word (2 tries)
   * Pass all three: steal 5-15% of the target's BANK into your wallet.
   * Fail any of them (or run out of time): you are traced and pay the target a fine.
   */
  const HACK_WORDS = [
    'FIREWALL', 'MAINFRAME', 'ENCRYPTION', 'PASSWORD', 'DATABASE', 'TERMINAL', 'NETWORK', 'PROTOCOL',
    'MALWARE', 'BACKDOOR', 'KEYLOGGER', 'BANDWIDTH', 'ALGORITHM', 'SATELLITE', 'OVERRIDE', 'CIPHER',
    'PAYLOAD', 'EXPLOIT', 'SECURITY', 'PROXY', 'SERVER', 'HARDWARE', 'SOFTWARE', 'BLACKOUT',
  ];
  const HACK_MIN_WALLET = 500; // needed to cover the fine if you get traced
  const HACK_MIN_TARGET_BANK = 1000;
  const PIN_MAX = 100;
  const PIN_TRIES = 7;
  const hacks = new Map(); // hackerId -> session

  function scramble(word) {
    let out = word;
    for (let n = 0; n < 20 && out === word; n++) {
      const a = word.split('');
      for (let k = a.length - 1; k > 0; k--) {
        const j = Math.floor(Math.random() * (k + 1));
        [a[k], a[j]] = [a[j], a[k]];
      }
      out = a.join('');
    }
    return out;
  }

  function hackCard(h, { body, rows = [], color = 0x1f8b4c } = {}) {
    const c = new ContainerBuilder()
      .setAccentColor(color)
      .addTextDisplayComponents(
        text(`## Bank Hack\n> **Target:** <@${h.targetId}>${h.deadline ? `\n> **Time Left:** <t:${unix(h.deadline)}:R>` : ''}`),
      )
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(text(body));
    if (rows.length) c.addSeparatorComponents(divider()).addActionRowComponents(...rows);
    c.addSeparatorComponents(divider()).addTextDisplayComponents(footerLine(Date.now()));
    return [c];
  }

  // pushes the latest screen to the hacker (button press, modal or timer)
  const hackShow = (h, payload, i) => {
    const msg = { components: payload, flags: V2, allowedMentions: { parse: [] } };
    return i ? i.update(msg) : h.root.editReply(msg).catch((err) => console.error('[hack edit]', err.message));
  };

  function hackArm(h, ms) {
    clearTimeout(h.timer);
    h.deadline = Date.now() + ms;
    h.timer = setTimeout(() => {
      if (hacks.get(h.hackerId) === h) hackFail(h, 'You ran out of time and the bank\'s security traced you.');
    }, ms);
  }

  async function hackAnnounce(h, title, body, color) {
    try {
      await h.root.channel?.send({
        components: [gcard(title, body, color)],
        flags: V2,
        allowedMentions: { parse: [], users: [h.targetId] },
      });
    } catch (err) {
      console.error('[hack announce]', err.message);
    }
  }

  function hackEnd(h) {
    clearTimeout(h.timer);
    clearTimeout(h.revealTimer);
    if (hacks.get(h.hackerId) === h) hacks.delete(h.hackerId);
  }

  async function hackFail(h, reason, i) {
    hackEnd(h);
    const me = acct(h.hackerId);
    const t = acct(h.targetId);
    const fine = Math.min(me.wallet, Math.max(1, Math.floor(me.wallet * rand(0.15, 0.3))));
    me.wallet -= fine;
    t.wallet += fine;
    save();
    await hackShow(
      h,
      hackCard({ ...h, deadline: null }, {
        body: `### Hack Failed\n> ${reason}\n> You were traced and had to pay <@${h.targetId}> **${money(fine)}**.\n> **Wallet:** ${money(me.wallet)}`,
        color: RED,
      }),
      i,
    );
    await hackAnnounce(
      h,
      'Hack Failed',
      `> <@${h.hackerId}> tried to hack into <@${h.targetId}>'s bank account but was traced, and paid them **${money(fine)}**.`,
      RED,
    );
  }

  async function hackWin(h, i) {
    hackEnd(h);
    const me = acct(h.hackerId);
    const t = acct(h.targetId);
    let stolen = Math.max(1, Math.floor(t.bank * rand(0.05, 0.15)));
    if (gcfg.hackMaxSteal) stolen = Math.min(stolen, gcfg.hackMaxSteal);
    stolen = Math.min(stolen, t.bank);
    t.bank -= stolen;
    me.wallet += stolen;
    t.hackShieldUntil = Date.now() + gcfg.hackShieldMs;
    save();
    await hackShow(
      h,
      hackCard({ ...h, deadline: null }, {
        body:
          `### Access Granted\n> You broke through all three layers of security and transferred **${money(stolen)}** to your wallet.\n` +
          `> **Wallet:** ${money(me.wallet)}\n-# Deposit it before someone robs you.`,
        color: GREEN,
      }),
      i,
    );
    await hackAnnounce(
      h,
      'Bank Breach',
      `> <@${h.hackerId}> hacked into <@${h.targetId}>'s bank account and stole **${money(stolen)}**!`,
      GREEN,
    );
  }

  /* ---- stage screens ---- */

  function firewallReveal(h) {
    return hackCard(h, {
      body:
        '### Stage 1/3 · Firewall\n> Memorise the access code. It disappears in **4 seconds**.\n' +
        `# \`${h.data.code.join(' ')}\``,
    });
  }

  function firewallKeypad(h) {
    const entered = h.data.code.map((d, n) => (n < h.data.pos ? d : '_')).join(' ');
    const key = (d) =>
      new ButtonBuilder().setCustomId(`hk_key_${h.hackerId}_${d}`).setLabel(String(d)).setStyle(ButtonStyle.Secondary);
    return hackCard(h, {
      body: `### Stage 1/3 · Firewall\n> Enter the access code in the right order. One wrong key locks you out.\n> **Entered:** \`${entered}\``,
      rows: [
        new ActionRowBuilder().addComponents([0, 1, 2, 3, 4].map(key)),
        new ActionRowBuilder().addComponents([5, 6, 7, 8, 9].map(key)),
      ],
    });
  }

  function passwordScreen(h, notice = '') {
    const d = h.data;
    const tries = d.history.length
      ? d.history.map((g) => `\`${g.n} ${g.n < d.pin ? 'higher' : 'lower'}\``).join(' ')
      : '*No guesses yet*';
    return hackCard(h, {
      body:
        `### Stage 2/3 · Password\n> Crack the PIN between **1** and **${PIN_MAX}**. After each guess you learn if the PIN is higher or lower.\n` +
        `> **Attempts Left:** ${PIN_TRIES - d.history.length}\n> **Guesses:** ${tries}${notice ? `\n-# ${notice}` : ''}`,
      rows: [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`hk_guess_${h.hackerId}`).setLabel('Enter PIN').setStyle(ButtonStyle.Primary),
        ),
      ],
    });
  }

  function decryptScreen(h, notice = '') {
    const d = h.data;
    return hackCard(h, {
      body:
        `### Stage 3/3 · Decrypt\n> Unscramble the encrypted file name to unlock the vault.\n# \`${d.scrambled}\`\n` +
        `> **Hint:** ${d.word.length} letters, starts with **${d.word[0]}**\n> **Attempts Left:** ${d.triesLeft}${notice ? `\n-# ${notice}` : ''}`,
      rows: [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`hk_word_${h.hackerId}`).setLabel('Decrypt').setStyle(ButtonStyle.Primary),
        ),
      ],
    });
  }

  function startPassword(h) {
    h.stage = 2;
    h.data = { pin: 1 + Math.floor(Math.random() * PIN_MAX), history: [] };
    hackArm(h, 90_000);
  }

  function startDecrypt(h) {
    const word = HACK_WORDS[Math.floor(Math.random() * HACK_WORDS.length)];
    h.stage = 3;
    h.data = { word, scrambled: scramble(word), triesLeft: 2 };
    hackArm(h, 45_000);
  }

  /* ---- /hack ---- */

  async function handleHack(i) {
    const target = i.options.getUser('member', true);
    if (target.bot || target.id === i.user.id) return fail(i, 'You cannot hack that user.');
    if (hacks.has(i.user.id)) return fail(i, 'You are already in the middle of a hack.');
    const me = acct(i.user.id);
    const t = acct(target.id);
    const next = (me.lastHack || 0) + gcfg.hackCooldownMs;
    if (Date.now() < next) return fail(i, `Your equipment is still cooling down. You can hack again <t:${unix(next)}:R>.`);
    if (me.wallet < HACK_MIN_WALLET) {
      return fail(i, `You need at least **${money(HACK_MIN_WALLET)}** in your wallet to cover the risk of getting traced.`);
    }
    if ((t.hackShieldUntil || 0) > Date.now()) {
      return fail(i, `<@${target.id}>'s bank upgraded its security after a recent breach. Try again <t:${unix(t.hackShieldUntil)}:R>.`);
    }
    if (t.bank < HACK_MIN_TARGET_BANK) return fail(i, `<@${target.id}>'s bank account is not worth hacking.`);

    me.lastHack = Date.now();
    save();

    const h = {
      hackerId: i.user.id,
      targetId: target.id,
      root: i,
      stage: 1,
      data: { code: Array.from({ length: 5 }, () => Math.floor(Math.random() * 10)), pos: 0, hidden: false },
      deadline: null,
      timer: null,
      revealTimer: null,
    };
    hacks.set(i.user.id, h);

    await i.reply({ components: firewallReveal(h), flags: V2 | EPHEMERAL, allowedMentions: { parse: [] } });
    h.revealTimer = setTimeout(() => {
      if (hacks.get(h.hackerId) !== h) return;
      h.data.hidden = true;
      hackArm(h, 20_000);
      hackShow(h, firewallKeypad(h));
    }, 4_000);
  }

  async function handleHackButton(i) {
    const [, action, uid, digit] = i.customId.split('_');
    if (i.user.id !== uid) return fail(i, 'This is not your hack.');
    const h = hacks.get(uid);
    if (!h) return fail(i, 'This hack has already ended.');

    if (action === 'key') {
      if (h.stage !== 1 || !h.data.hidden) return fail(i, 'Wait for the keypad to appear.');
      if (Number(digit) !== h.data.code[h.data.pos]) {
        return hackFail(h, `Wrong key. The code was \`${h.data.code.join(' ')}\` and the firewall locked you out.`, i);
      }
      h.data.pos++;
      if (h.data.pos < h.data.code.length) return hackShow(h, firewallKeypad(h), i);
      startPassword(h);
      return hackShow(h, passwordScreen(h, 'Firewall bypassed.'), i);
    }

    if (action === 'guess' && h.stage === 2) {
      return i.showModal(
        new ModalBuilder()
          .setCustomId(`hkm_pin_${uid}`)
          .setTitle('Crack the PIN')
          .addComponents(
            new ActionRowBuilder().addComponents(
              new TextInputBuilder()
                .setCustomId('value')
                .setLabel(`Your guess (1 to ${PIN_MAX})`)
                .setStyle(TextInputStyle.Short)
                .setRequired(true)
                .setMaxLength(3),
            ),
          ),
      );
    }

    if (action === 'word' && h.stage === 3) {
      return i.showModal(
        new ModalBuilder()
          .setCustomId(`hkm_word_${uid}`)
          .setTitle('Decrypt the File')
          .addComponents(
            new ActionRowBuilder().addComponents(
              new TextInputBuilder()
                .setCustomId('value')
                .setLabel('The unscrambled word')
                .setStyle(TextInputStyle.Short)
                .setRequired(true)
                .setMaxLength(20),
            ),
          ),
      );
    }

    return fail(i, 'That step is over.');
  }

  async function handleHackModal(i) {
    const [, kind, uid] = i.customId.split('_');
    const h = hacks.get(uid);
    if (!h || i.user.id !== uid) return fail(i, 'This hack has already ended.');
    const value = i.fields.getTextInputValue('value').trim();

    if (kind === 'pin' && h.stage === 2) {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 1 || n > PIN_MAX) return hackShow(h, passwordScreen(h, `Enter a whole number from 1 to ${PIN_MAX}.`), i);
      if (n === h.data.pin) {
        startDecrypt(h);
        return hackShow(h, decryptScreen(h, 'Password cracked.'), i);
      }
      h.data.history.push({ n });
      if (h.data.history.length >= PIN_TRIES) return hackFail(h, `You ran out of attempts. The PIN was **${h.data.pin}**.`, i);
      return hackShow(h, passwordScreen(h, `${n} is wrong. The PIN is ${n < h.data.pin ? 'higher' : 'lower'}.`), i);
    }

    if (kind === 'word' && h.stage === 3) {
      if (value.toUpperCase().replace(/[^A-Z]/g, '') === h.data.word) return hackWin(h, i);
      h.data.triesLeft--;
      if (h.data.triesLeft <= 0) return hackFail(h, `Decryption failed. The word was **${h.data.word}**.`, i);
      return hackShow(h, decryptScreen(h, `"${clean(value, 20)}" is wrong.`), i);
    }

    return fail(i, 'That step is over.');
  }

  /* ---------------- jobs (/job, /work) ---------------- */
  /*
   * Pick a job with /job apply, then /work once per cooldown. Every job is its own quick minigame:
   *   Police Officer - memorise a BOLO, then pick the right suspect from 4 traffic stops
   *   Firefighter    - put out every fire on a 3x3 grid before it spreads (fires can spread as you work)
   *   Paramedic      - work out the right medication dose for the patient
   *   Mechanic       - memorise the wiring order, then reconnect the wires
   *   Taxi Driver    - pick the fastest route from distance and speed
   *   Dispatcher     - answer 2 radio 10-code questions in a row
   * Success pays a random amount in the job's range (+5% per successful shift in a row, max +25%).
   * Failure (or running out of time) pays a quarter of the job's minimum and resets the streak.
   */
  const payRange = (key, dmin, dmax) => {
    const m = env(`JOB_PAY_${key}`).match(/(\d+)\D+(\d+)/);
    let lo = m ? Number(m[1]) : dmin;
    let hi = m ? Number(m[2]) : dmax;
    if (lo > hi) [lo, hi] = [hi, lo];
    return [lo, hi];
  };
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const shuffle = (arr) => {
    const a = [...arr];
    for (let k = a.length - 1; k > 0; k--) {
      const j = Math.floor(Math.random() * (k + 1));
      [a[k], a[j]] = [a[j], a[k]];
    }
    return a;
  };
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const workSessions = new Map(); // userId -> shift

  const wbtn = (s, value, label, style = ButtonStyle.Secondary, disabled = false) =>
    new ButtonBuilder()
      .setCustomId(`wk_${s.userId}_${s.id}_${value}`)
      .setLabel(label)
      .setStyle(style)
      .setDisabled(disabled);
  const rowsOf = (buttons, size) => {
    const rows = [];
    for (let k = 0; k < buttons.length; k += size) rows.push(new ActionRowBuilder().addComponents(buttons.slice(k, k + size)));
    return rows;
  };

  /* ---- Police Officer ---- */
  const SHIRTS = ['red', 'blue', 'green', 'black', 'white', 'yellow'];
  const HATS = ['a cap', 'a beanie', 'no hat', 'a cowboy hat'];
  const CARS = ['sedan', 'pickup truck', 'motorbike', 'SUV', 'van'];
  const suspectLabel = (x) => `${cap(x.shirt)} shirt, ${x.hat}, ${x.car}`;

  /* ---- Paramedic: basic first aid ---- */
  const PATIENTS = [
    { call: 'A man collapsed in the street. He is not breathing and has no pulse.', fix: 'Start CPR' },
    { call: 'A worker cut his arm on glass and is bleeding heavily.', fix: 'Apply pressure to the wound' },
    { call: 'A woman at a restaurant is clutching her throat and cannot speak.', fix: 'Do abdominal thrusts' },
    { call: 'A bee sting victim has a swollen face and is struggling to breathe.', fix: 'Use an EpiPen' },
    { call: 'A cook burned his hand on a hot pan.', fix: 'Cool it under running water' },
    { call: 'A skater fell and his leg is bent the wrong way.', fix: 'Splint the leg' },
    { call: 'A diabetic driver is shaky, sweaty and confused.', fix: 'Give him sugar' },
    { call: 'A crash victim is unconscious but breathing normally.', fix: 'Put him in the recovery position' },
    { call: 'A hiker is shivering hard after falling into a cold lake.', fix: 'Warm him up with blankets' },
    { call: 'A man was found with pinpoint pupils after a suspected opioid overdose.', fix: 'Give naloxone' },
  ];

  /* ---- Mechanic ---- */
  const WIRES = ['Red', 'Blue', 'Green', 'Yellow', 'White', 'Black'];

  /* ---- Dispatcher (standard APCO ten-codes) ---- */
  const TEN_CODES = {
    '10-1': 'Poor reception',
    '10-4': 'Acknowledged',
    '10-6': 'Busy',
    '10-7': 'Out of service',
    '10-8': 'In service',
    '10-9': 'Repeat your last message',
    '10-20': 'Location',
    '10-22': 'Disregard',
  };

  const JOBS = {
    police: {
      name: 'Police Officer',
      pay: payRange('POLICE', 250, 500),
      about: 'Memorise the BOLO, then pick the right suspect out of four traffic stops.',
      memoryMs: 5_000,
      timeMs: 15_000,
      setup() {
        const suspect = { shirt: pick(SHIRTS), hat: pick(HATS), car: pick(CARS) };
        const options = [suspect];
        const keys = ['shirt', 'hat', 'car'];
        const pools = { shirt: SHIRTS, hat: HATS, car: CARS };
        while (options.length < 4) {
          const k = pick(keys);
          const decoy = { ...suspect, [k]: pick(pools[k].filter((v) => v !== suspect[k])) };
          if (!options.some((o) => suspectLabel(o) === suspectLabel(decoy))) options.push(decoy);
        }
        const shuffled = shuffle(options);
        return { phase: 'show', suspect, options: shuffled, correct: shuffled.indexOf(suspect) };
      },
      screen(s, notice) {
        const d = s.data;
        if (d.phase === 'show') {
          return workCard(s, {
            body: `### BOLO Received\n> Memorise the suspect. The description disappears in **5 seconds**.\n# ${suspectLabel(d.suspect)}`,
          });
        }
        return workCard(s, {
          body: `### Traffic Stops\n> Four vehicles were pulled over. Which one is your suspect?${notice ? `\n-# ${notice}` : ''}`,
          rows: rowsOf(d.options.map((o, n) => wbtn(s, n, suspectLabel(o))), 2),
        });
      },
      answer(s, value) {
        const d = s.data;
        if (Number(value) === d.correct) return { result: 'win', text: 'You arrested the right suspect. Good police work.' };
        return { result: 'lose', text: `Wrong person. The suspect was **${suspectLabel(d.suspect)}**.` };
      },
    },

    firefighter: {
      name: 'Firefighter',
      pay: payRange('FIREFIGHTER', 250, 500),
      about: 'Put out every fire on the grid before it spreads. Spraying empty rooms wastes water.',
      timeMs: 15_000,
      setup() {
        return { fires: new Set(shuffle([...Array(9).keys()]).slice(0, 4)), out: new Set(), wasted: 0, spread: 0 };
      },
      screen(s, notice) {
        const d = s.data;
        const left = [...d.fires].filter((t) => !d.out.has(t)).length;
        const tiles = [...Array(9).keys()].map((t) => {
          if (d.out.has(t)) return wbtn(s, t, 'OUT', ButtonStyle.Success, true);
          if (d.fires.has(t)) return wbtn(s, t, 'FIRE', ButtonStyle.Danger);
          return wbtn(s, t, '·', ButtonStyle.Secondary);
        });
        return workCard(s, {
          body:
            '### Structure Fire\n> Put out every fire before the building is lost. Fires can spread while you work, and spraying an empty room wastes water.\n' +
            `> **Fires Left:** ${left} · **Water Wasted:** ${d.wasted}/2${notice ? `\n-# ${notice}` : ''}`,
          rows: rowsOf(tiles, 3),
        });
      },
      answer(s, value) {
        const d = s.data;
        const t = Number(value);
        if (d.fires.has(t) && !d.out.has(t)) {
          d.out.add(t);
          let notice = 'Fire out.';
          // the fire can spread to an empty room (at most 3 times per shift)
          const empty = [...Array(9).keys()].filter((x) => !d.fires.has(x));
          if (d.spread < 3 && empty.length && Math.random() < 0.35) {
            d.fires.add(pick(empty));
            d.spread++;
            notice = 'Fire out, but the flames spread to another room!';
          }
          if ([...d.fires].every((x) => d.out.has(x))) {
            return { result: 'win', text: `The building is saved. You put out ${d.fires.size} fires with ${d.wasted} water wasted.` };
          }
          return { result: 'continue', notice };
        }
        d.wasted++;
        if (d.wasted > 2) return { result: 'lose', text: 'You ran out of water and the fire took the building.' };
        return { result: 'continue', notice: 'That room was empty. Water wasted.' };
      },
    },

    paramedic: {
      name: 'Paramedic',
      pay: payRange('PARAMEDIC', 300, 550),
      about: 'Two patients come in. Pick the right treatment for each one before time runs out.',
      timeMs: 20_000,
      setup() {
        return { cases: shuffle(PATIENTS).slice(0, 2), q: 0, options: [] };
      },
      screen(s, notice) {
        const d = s.data;
        const pt = d.cases[d.q];
        if (d.options.forCase !== d.q) {
          const wrong = shuffle(PATIENTS.filter((p) => p.fix !== pt.fix).map((p) => p.fix)).slice(0, 3);
          d.options = shuffle([pt.fix, ...wrong]);
          d.options.forCase = d.q;
        }
        return workCard(s, {
          body: `### Patient ${d.q + 1} of 2\n> ${pt.call}\n> What do you do first?${notice ? `\n-# ${notice}` : ''}`,
          rows: rowsOf(d.options.map((fix, n) => wbtn(s, n, fix)), 2),
        });
      },
      answer(s, value) {
        const d = s.data;
        const pt = d.cases[d.q];
        if (d.options[Number(value)] !== pt.fix) {
          return { result: 'lose', text: `Wrong call. For that patient you needed to **${pt.fix.toLowerCase()}**.` };
        }
        d.q++;
        if (d.q === d.cases.length) return { result: 'win', text: 'Both patients made it to the hospital. Great work.' };
        return { result: 'continue', notice: `Correct. ${pt.fix}. Next patient!` };
      },
    },

    mechanic: {
      name: 'Mechanic',
      pay: payRange('MECHANIC', 200, 450),
      about: 'Memorise the wiring order, then reconnect the wires without a mistake.',
      memoryMs: 4_000,
      timeMs: 15_000,
      setup() {
        return { phase: 'show', order: shuffle(WIRES).slice(0, 4), pos: 0 };
      },
      screen(s, notice) {
        const d = s.data;
        if (d.phase === 'show') {
          return workCard(s, {
            body: `### Engine Repair\n> Memorise the wiring order. It disappears in **4 seconds**.\n# ${d.order.join(' → ')}`,
          });
        }
        const done = d.order.map((w, n) => (n < d.pos ? w : '___')).join(' → ');
        return workCard(s, {
          body: `### Engine Repair\n> Reconnect the wires in the right order. One wrong wire and the engine sparks.\n> **Connected:** \`${done}\`${
            notice ? `\n-# ${notice}` : ''
          }`,
          rows: rowsOf(WIRES.map((w) => wbtn(s, w, w)), 3),
        });
      },
      answer(s, value) {
        const d = s.data;
        if (value !== d.order[d.pos]) return { result: 'lose', text: `Sparks fly! The order was **${d.order.join(' → ')}**.` };
        d.pos++;
        if (d.pos === d.order.length) return { result: 'win', text: 'The engine roars back to life. Customer is happy.' };
        return { result: 'continue', notice: `${value} connected.` };
      },
    },

    taxi: {
      name: 'Taxi Driver',
      pay: payRange('TAXI', 150, 400),
      about: 'Your passenger is in a hurry. Pick the fastest route from its distance and speed.',
      timeMs: 15_000,
      setup() {
        for (;;) {
          const routes = ['A', 'B', 'C'].map((name) => {
            const km = 5 + Math.floor(Math.random() * 16);
            const kmh = pick([30, 40, 50, 60]);
            return { name, km, kmh, min: Math.round((km / kmh) * 600) / 10 };
          });
          const sorted = [...routes].sort((x, y) => x.min - y.min);
          if (sorted[1].min - sorted[0].min >= 1) return { routes, best: sorted[0].name };
        }
      },
      screen(s, notice) {
        const d = s.data;
        return workCard(s, {
          body:
            '### Taxi Fare\n> Your passenger is late for a flight. Pick the **fastest** route.\n' +
            d.routes.map((r) => `> **Route ${r.name}:** ${r.km} km at ${r.kmh} km/h`).join('\n') +
            (notice ? `\n-# ${notice}` : ''),
          rows: rowsOf(d.routes.map((r) => wbtn(s, r.name, `Route ${r.name}`)), 3),
        });
      },
      answer(s, value) {
        const d = s.data;
        const r = d.routes.find((x) => x.name === value);
        const best = d.routes.find((x) => x.name === d.best);
        if (value === d.best) return { result: 'win', text: `You made it in **${r.min} minutes**. Your passenger left a big tip.` };
        return { result: 'lose', text: `Route ${r.name} took ${r.min} minutes. Route ${best.name} was fastest at **${best.min} minutes**.` };
      },
    },

    dispatcher: {
      name: 'Dispatcher',
      pay: payRange('DISPATCHER', 200, 400),
      about: 'Answer two radio ten-code questions in a row without a mistake.',
      timeMs: 20_000,
      setup() {
        const codes = shuffle(Object.keys(TEN_CODES)).slice(0, 2);
        return { codes, q: 0, options: [] };
      },
      screen(s, notice) {
        const d = s.data;
        const code = d.codes[d.q];
        if (!d.options.length || d.options.code !== code) {
          const wrong = shuffle(Object.keys(TEN_CODES).filter((c) => c !== code)).slice(0, 3);
          d.options = shuffle([code, ...wrong]);
          d.options.code = code;
        }
        return workCard(s, {
          body: `### Radio Traffic\n> A unit radios in: **"${code}"**. What does it mean?\n> Question ${d.q + 1} of 2${notice ? `\n-# ${notice}` : ''}`,
          rows: rowsOf(d.options.map((c, n) => wbtn(s, n, TEN_CODES[c])), 2),
        });
      },
      answer(s, value) {
        const d = s.data;
        const code = d.codes[d.q];
        if (d.options[Number(value)] !== code) {
          return { result: 'lose', text: `Wrong. **${code}** means **${TEN_CODES[code]}**. The unit is confused.` };
        }
        d.q++;
        if (d.q === d.codes.length) return { result: 'win', text: 'Clear radio traffic all shift. The units are happy.' };
        return { result: 'continue', notice: `Correct, ${code} means ${TEN_CODES[code]}.` };
      },
    },
  };

  function workCard(s, { body, rows = [], color = cfg.color } = {}) {
    const job = JOBS[s.job];
    const c = new ContainerBuilder()
      .setAccentColor(color)
      .addTextDisplayComponents(text(`## ${job.name} | Shift${s.deadline ? `\n> **Time Left:** <t:${unix(s.deadline)}:R>` : ''}`))
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(text(body));
    if (rows.length) c.addSeparatorComponents(divider()).addActionRowComponents(...rows);
    c.addSeparatorComponents(divider()).addTextDisplayComponents(footerLine(Date.now()));
    return [c];
  }

  const workShow = (s, payload, i) => {
    const msg = { components: payload, flags: V2, allowedMentions: { parse: [] } };
    return i ? i.update(msg) : s.root.editReply(msg).catch((err) => console.error('[work edit]', err.message));
  };

  function workArm(s, ms) {
    clearTimeout(s.timer);
    s.deadline = Date.now() + ms;
    s.timer = setTimeout(() => {
      if (workSessions.get(s.userId) === s) workFinish(s, false, 'You ran out of time.');
    }, ms);
  }

  async function workFinish(s, won, reason, i) {
    clearTimeout(s.timer);
    clearTimeout(s.revealTimer);
    if (workSessions.get(s.userId) === s) workSessions.delete(s.userId);
    const job = JOBS[s.job];
    const a = acct(s.userId);
    const [lo, hi] = job.pay;
    let pay;
    let streakLine;
    if (won) {
      const base = lo + Math.floor(Math.random() * (hi - lo + 1));
      const streak = Math.min(a.workStreak || 0, 5);
      const bonus = Math.floor(base * 0.05 * streak);
      pay = base + bonus;
      a.workStreak = (a.workStreak || 0) + 1;
      streakLine = `> **Streak:** ${a.workStreak} shift${a.workStreak === 1 ? '' : 's'} in a row${bonus ? ` (+${money(bonus)} bonus)` : ''}`;
    } else {
      pay = Math.floor(lo * 0.25);
      a.workStreak = 0;
      streakLine = '> **Streak:** reset';
    }
    a.wallet += pay;
    a.shifts = (a.shifts || 0) + 1;
    save();
    return workShow(
      s,
      workCard({ ...s, deadline: null }, {
        body:
          `### ${won ? 'Shift Complete' : 'Rough Shift'}\n> ${reason}\n` +
          `> **Earned:** ${money(pay)}${won ? '' : ' (partial pay)'}\n${streakLine}\n` +
          `> **Wallet:** ${money(a.wallet)}\n-# Next shift <t:${unix(a.lastWork + gcfg.workCooldownMs)}:R>.`,
        color: won ? GREEN : RED,
      }),
      i,
    );
  }

  async function handleWork(i) {
    const a = acct(i.user.id);
    const job = JOBS[a.job];
    if (!job) return fail(i, 'You do not have a job yet. See them with `/job list`, then pick one with `/job apply`.');
    if (workSessions.has(i.user.id)) return fail(i, 'You are already working a shift.');
    const next = (a.lastWork || 0) + gcfg.workCooldownMs;
    if (Date.now() < next) return fail(i, `You are off the clock. Your next shift starts <t:${unix(next)}:R>.`);

    a.lastWork = Date.now();
    save();
    const s = {
      id: randomBytes(3).toString('hex'),
      userId: i.user.id,
      job: a.job,
      root: i,
      data: job.setup(),
      deadline: null,
      timer: null,
      revealTimer: null,
    };
    workSessions.set(i.user.id, s);

    if (job.memoryMs) {
      await i.reply({ components: job.screen(s), flags: V2 | EPHEMERAL, allowedMentions: { parse: [] } });
      s.revealTimer = setTimeout(() => {
        if (workSessions.get(s.userId) !== s) return;
        s.data.phase = 'answer';
        workArm(s, job.timeMs);
        workShow(s, job.screen(s));
      }, job.memoryMs);
    } else {
      workArm(s, job.timeMs);
      await i.reply({ components: job.screen(s), flags: V2 | EPHEMERAL, allowedMentions: { parse: [] } });
    }
  }

  async function handleWorkButton(i) {
    const [, uid, sid, value] = i.customId.split('_');
    if (i.user.id !== uid) return fail(i, 'This is not your shift.');
    const s = workSessions.get(uid);
    if (!s || s.id !== sid) return fail(i, 'This shift has already ended.');
    const job = JOBS[s.job];
    if (job.memoryMs && s.data.phase !== 'answer') return fail(i, 'Wait for the description to disappear first.');
    const r = job.answer(s, value);
    if (r.result === 'continue') return workShow(s, job.screen(s, r.notice), i);
    return workFinish(s, r.result === 'win', r.text, i);
  }

  async function handleJob(i) {
    const sub = i.options.getSubcommand();
    const a = acct(i.user.id);

    if (sub === 'list') {
      const lines = Object.entries(JOBS).map(
        ([key, j]) =>
          `**${j.name}**${a.job === key ? ' *(your job)*' : ''} · ${money(j.pay[0])} to ${money(j.pay[1])} per shift\n> ${j.about}`,
      );
      return send(
        i,
        'Jobs',
        `${lines.join('\n\n')}\n\n-# Pick one with /job apply, then use /work every ${Math.round(gcfg.workCooldownMs / 60_000)} minutes. ` +
          'Successful shifts in a row earn up to +25% bonus pay.',
        { eph: true },
      );
    }

    if (sub === 'apply') {
      const key = i.options.getString('job', true);
      const job = JOBS[key];
      if (!job) return fail(i, 'That job does not exist.');
      if (a.job === key) return fail(i, `You already work as a **${job.name}**.`);
      const next = (a.lastJobChange || 0) + gcfg.jobSwitchMs;
      if (a.job && Date.now() < next) return fail(i, `You can change jobs again <t:${unix(next)}:R>.`);
      a.job = key;
      a.lastJobChange = Date.now();
      a.workStreak = 0;
      save();
      return send(
        i,
        "You're Hired",
        `> <@${i.user.id}> now works as a **${job.name}**.\n> **Pay:** ${money(job.pay[0])} to ${money(job.pay[1])} per shift\n> ${job.about}\n-# Use /work to start your first shift.`,
        { color: GREEN },
      );
    }

    if (sub === 'quit') {
      if (!a.job) return fail(i, 'You do not have a job.');
      const old = JOBS[a.job]?.name || 'your job';
      a.job = null;
      a.workStreak = 0;
      save();
      return send(i, 'You Quit', `> You quit your job as a **${old}**.`, { eph: true });
    }
  }

  /* ---------------- router ---------------- */

  const HANDLERS = {
    balance: handleBalance,
    hourly: handleHourly,
    deposit: (i) => handleMove(i, true),
    withdraw: (i) => handleMove(i, false),
    pay: handlePay,
    rob: handleRob,
    leaderboard: handleLeaderboard,
    economy: handleEconomy,
    blackjack: handleBlackjack,
    rps: handleRps,
    hack: handleHack,
    job: handleJob,
    work: handleWork,
  };

  client.on('interactionCreate', async (i) => {
    try {
      if (i.isChatInputCommand() && HANDLERS[i.commandName]) return await HANDLERS[i.commandName](i);
      if (i.isButton() && i.customId.startsWith('bj_')) return await handleBlackjackButton(i);
      if (i.isButton() && i.customId.startsWith('rps_')) return await handleRpsButton(i);
      if (i.isButton() && i.customId.startsWith('hk_')) return await handleHackButton(i);
      if (i.isButton() && i.customId.startsWith('wk_')) return await handleWorkButton(i);
      if (i.isModalSubmit() && i.customId.startsWith('hkm_')) return await handleHackModal(i);
    } catch (err) {
      console.error('[games]', err);
      const payload = { content: 'Something went wrong. Please try again.', flags: EPHEMERAL };
      if (i.deferred || i.replied) i.followUp(payload).catch(() => {});
      else if (i.isRepliable()) i.reply(payload).catch(() => {});
    }
  });

  console.log(
    `[games] counting=${gcfg.countingChannelId || 'off'} blackjack=${gcfg.blackjackChannelId || 'any channel'} hourlyRoles=${gcfg.hourlyRoles.length}`,
  );
}

/* ================================================================== */
/* ER:LC AUTOMATION (/erlc-dashboard)                                 */
/* ================================================================== */

/**
 * ER:LC AUTOMATION
 *
 * /erlc-dashboard (ERLC_DASHBOARD_ROLE_IDS or Administrator) opens a private dashboard where you can:
 *   - set commands that run every X minutes, ONLY while players are in the server (e.g. ":m Join our Discord!")
 *   - set a private message sent to every player who joins (":pm <player> <text>", use {player} for their name)
 *   - turn the automation on / off, or run the timed commands right now
 * Settings are saved in data/state.json.
 *
 * .env:
 *   ERLC_DASHBOARD_ROLE_IDS=id,id      who can open the dashboard (Administrator always can)
 *   ERLC_COMMAND_GAP_SECONDS=5         wait between commands so ER:LC does not rate limit us
 *   ERLC_AUTO_ENABLED=true             turn the automation on at every start
 *   ERLC_AUTO_INTERVAL_MINUTES=5       minutes between messages (2-60)
 *   ERLC_AUTO_COMMANDS=":h Need help? Call !mod|:m Join our Discord!"   timed commands, separated by |.
 *                                      They are sent ONE at a time, in order: the 1st, then the 2nd after the interval, ...
 *   ERLC_JOIN_PM="Welcome {player}!"   private message to every player who joins ({player} = their name)
 *   Any of these that are set win at every restart, so they are never lost.
 */
function setupErlcAuto(ctx) {
  const dashRoleIds = [...new Set(env('ERLC_DASHBOARD_ROLE_IDS').match(/\d{17,20}/g) || [])];
  const gapMs = Math.max(2, Number(env('ERLC_COMMAND_GAP_SECONDS')) || 5) * 1000;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const auto = () => {
    const a = (state.erlcAuto ||= {});
    a.enabled ??= false;
    a.intervalMinutes ??= 5;
    a.commands ||= [];
    a.joinPm ??= '';
    a.lastRun ??= 0;
    return a;
  };
  const canUse = (member) =>
    member?.permissions.has(PermissionFlagsBits.Administrator) || dashRoleIds.some((id) => member.roles.cache.has(id));

  // Settings from .env win at every start, so they never get lost. Leave a line out to manage it in the dashboard only.
  const strip = (v) => String(v || '').trim().replace(/^["']|["']$/g, '');
  const fromEnv = {
    enabled: env('ERLC_AUTO_ENABLED') ? env('ERLC_AUTO_ENABLED').toLowerCase() === 'true' : undefined,
    intervalMinutes: env('ERLC_AUTO_INTERVAL_MINUTES')
      ? Math.min(60, Math.max(2, parseInt(env('ERLC_AUTO_INTERVAL_MINUTES'), 10) || 5))
      : undefined,
    commands: env('ERLC_AUTO_COMMANDS')
      ? strip(process.env.ERLC_AUTO_COMMANDS)
          .split('|')
          .map((l) => l.trim())
          .filter(Boolean)
          .map((l) => clean(l.startsWith(':') ? l : `:${l}`, 300))
          .slice(0, 10)
      : undefined,
    joinPm: process.env.ERLC_JOIN_PM !== undefined ? clean(strip(process.env.ERLC_JOIN_PM), 300) : undefined,
  };
  const envKeys = Object.keys(fromEnv).filter((k) => fromEnv[k] !== undefined);
  const envTag = (k) => (envKeys.includes(k) ? ' *(from .env)*' : '');

  /* ---------------- command queue (spaced out to avoid rate limits) ---------------- */

  const queue = [];
  let pumping = false;
  // urgent = put it at the front of the line (used for replies to players, e.g. ;rplog)
  function runCmd(command, urgent = false) {
    return new Promise((resolve) => {
      if (urgent) {
        // keep urgent ones in the order they came, ahead of normal ones
        const at = queue.findIndex((q) => !q.urgent);
        queue.splice(at === -1 ? queue.length : at, 0, { command, resolve, urgent: true });
      } else queue.push({ command, resolve });
      pump();
    });
  }
  erlcRunCmd = runCmd;
  async function pump() {
    if (pumping) return;
    pumping = true;
    while (queue.length) {
      const { command, resolve } = queue.shift();
      let ok = false;
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        try {
          await erlcCommand(command);
          ok = true;
        } catch (err) {
          if (err.status === 429 || err.code === 4001) {
            await sleep(10_000);
          } else {
            console.error(`[erlc auto] "${command}" failed: ${err.message}`);
            break;
          }
        }
      }
      resolve(ok);
      await sleep(gapMs);
    }
    pumping = false;
  }

  async function serverInfo() {
    try {
      const full = await getFull(30_000);
      return { ok: true, players: full.players.length };
    } catch (err) {
      if (err.status === 422 || err.code === 3002) return { ok: true, players: 0 };
      return { ok: false };
    }
  }

  /* ---------------- dashboard ---------------- */

  function buildDash(info, notice) {
    const a = auto();
    const server = !info
      ? 'Unknown'
      : !info.ok
        ? 'Unreachable (check the ER:LC key)'
        : info.players
          ? `Active (${info.players} in game)`
          : 'Empty (timed commands are paused)';
    const nextIdx = a.commands.length ? (a.nextIndex || 0) % a.commands.length : 0;
    const cmds = a.commands.length
      ? `\`\`\`\n${a.commands.map((c, n) => `${n + 1}. ${c}`).join('\n')}\n\`\`\`\n-# Sent one at a time, in order. Next up: #${nextIdx + 1}`
      : '> *No timed commands set.*';

    const c = shell(a.enabled ? 0x2ecc71 : cfg.color, '')
      .addTextDisplayComponents(
        text(
          '## ER:LC Automation Dashboard\n' +
            `> **Status:** ${a.enabled ? 'Enabled' : 'Disabled'}${envTag('enabled')}\n` +
            `> **Runs Every:** ${a.intervalMinutes} minute${a.intervalMinutes === 1 ? '' : 's'} (one command each time), only while players are in the server${envTag('intervalMinutes')}\n` +
            `> **Server:** ${server}\n` +
            `> **Last Run:** ${a.lastRun ? `<t:${unix(a.lastRun)}:R>` : 'Never'}`,
        ),
      )
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(text(`### Timed Commands${envTag('commands')}\n${cmds}`))
      .addTextDisplayComponents(
        text(
          `### Join Message${envTag('joinPm')}\n${a.joinPm ? `> \`:pm <player> ${clean(a.joinPm, 300)}\`` : '> *Off*'}\n` +
            '-# Use {player} in the join message for the player\'s name.',
        ),
      );
    if (notice) c.addSeparatorComponents(divider()).addTextDisplayComponents(text(`-# ${notice}`));
    if (envKeys.length) {
      c.addTextDisplayComponents(
        text('-# Settings marked *(from .env)* are reset to the .env value every time the bot restarts. Change them in .env to keep a change.'),
      );
    }
    c.addSeparatorComponents(divider()).addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('erlcdash_toggle')
          .setLabel(a.enabled ? 'Disable' : 'Enable')
          .setStyle(a.enabled ? ButtonStyle.Danger : ButtonStyle.Success),
        new ButtonBuilder().setCustomId('erlcdash_edit').setLabel('Edit Settings').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('erlcdash_run').setLabel('Run Now').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('erlcdash_refresh').setLabel('Refresh').setStyle(ButtonStyle.Secondary),
      ),
    );
    return [c];
  }

  function buildModal() {
    const a = auto();
    const cmds = new TextInputBuilder()
      .setCustomId('commands')
      .setLabel('Timed commands (one per line, sent in turn)')
      .setStyle(TextInputStyle.Paragraph)
      .setPlaceholder(':m Join our Discord server!\n:h Server code: LASRPSRN')
      .setRequired(false)
      .setMaxLength(2000);
    if (a.commands.length) cmds.setValue(a.commands.join('\n'));

    const interval = new TextInputBuilder()
      .setCustomId('interval')
      .setLabel('Run every how many minutes? (2 to 60)')
      .setStyle(TextInputStyle.Short)
      .setRequired(true)
      .setMaxLength(2)
      .setValue(String(a.intervalMinutes));

    const pm = new TextInputBuilder()
      .setCustomId('joinpm')
      .setLabel('Join message (leave blank to turn off)')
      .setStyle(TextInputStyle.Paragraph)
      .setPlaceholder('Welcome {player}! Join our Discord for updates.')
      .setRequired(false)
      .setMaxLength(300);
    if (a.joinPm) pm.setValue(a.joinPm);

    return new ModalBuilder()
      .setCustomId('erlcdash_modal')
      .setTitle('ER:LC Automation Settings')
      .addComponents(
        new ActionRowBuilder().addComponents(cmds),
        new ActionRowBuilder().addComponents(interval),
        new ActionRowBuilder().addComponents(pm),
      );
  }

  commands.push(
    new SlashCommandBuilder()
      .setName('erlc-dashboard')
      .setDescription('Open the ER:LC automation dashboard (Foundership only)')
      .toJSON(),
  );

  const denied = (i) =>
    i.reply({ content: 'You do not have permission to use the ER:LC dashboard.', flags: EPHEMERAL });

  client.on('interactionCreate', async (i) => {
    try {
      if (i.isChatInputCommand() && i.commandName === 'erlc-dashboard') {
        if (!canUse(i.member)) return denied(i);
        await i.deferReply({ flags: EPHEMERAL });
        return i.editReply({ components: buildDash(await serverInfo()), flags: V2 });
      }

      if (i.isButton() && i.customId.startsWith('erlcdash_')) {
        if (!canUse(i.member)) return denied(i);
        const a = auto();
        if (i.customId === 'erlcdash_edit') return i.showModal(buildModal());

        await i.deferUpdate();
        let notice = null;
        if (i.customId === 'erlcdash_toggle') {
          a.enabled = !a.enabled;
          save();
          notice = a.enabled ? 'Automation enabled.' : 'Automation disabled.';
          if (a.enabled && !a.commands.length && !a.joinPm) notice += ' Add timed commands or a join message with Edit Settings.';
          console.log(`[erlc auto] ${i.user.tag} ${a.enabled ? 'enabled' : 'disabled'} automation`);
        } else if (i.customId === 'erlcdash_run') {
          if (!a.commands.length) notice = 'There are no timed commands to run.';
          else {
            const results = await Promise.all(a.commands.map((c) => runCmd(c)));
            const okCount = results.filter(Boolean).length;
            a.lastRun = Date.now();
            save();
            notice = `Ran ${okCount} of ${a.commands.length} command${a.commands.length === 1 ? '' : 's'}.${
              okCount < a.commands.length ? ' Some failed (the server may be empty). Check the bot console.' : ''
            }`;
          }
        }
        return i.editReply({ components: buildDash(await serverInfo(), notice), flags: V2 });
      }

      if (i.isModalSubmit() && i.customId === 'erlcdash_modal') {
        if (!canUse(i.member)) return denied(i);
        const a = auto();
        const lines = i.fields
          .getTextInputValue('commands')
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .map((l) => clean(l.startsWith(':') ? l : `:${l}`, 300))
          .slice(0, 10);
        const minutes = parseInt(i.fields.getTextInputValue('interval'), 10);
        const notes = ['Settings saved.'];
        if (Number.isFinite(minutes)) a.intervalMinutes = Math.min(60, Math.max(2, minutes));
        else notes.push('The interval was not a number, so it was not changed.');
        a.commands = lines;
        a.nextIndex = 0;
        a.joinPm = clean(i.fields.getTextInputValue('joinpm'), 300);
        save();
        console.log(`[erlc auto] ${i.user.tag} updated the automation settings`);
        await i.deferUpdate();
        return i.editReply({ components: buildDash(await serverInfo(), notes.join(' ')), flags: V2 });
      }
    } catch (err) {
      console.error('[erlc dashboard]', err);
      const payload = { content: 'Something went wrong. Check the bot console.', flags: EPHEMERAL };
      if (i.deferred || i.replied) i.followUp(payload).catch(() => {});
      else if (i.isRepliable()) i.reply(payload).catch(() => {});
    }
  });

  /* ---------------- join messages (fed by the in-game log watcher) ---------------- */

  onErlcJoins = (joins) => {
    const a = auto();
    if (!a.enabled || !a.joinPm || !joins.length) return;
    for (const e of joins.slice(0, 20)) {
      const name = e.player?.name;
      if (!name || name === 'Unknown') continue;
      runCmd(`:pm ${name} ${a.joinPm.replace(/\{player\}/gi, name)}`);
    }
  };

  /* ---------------- timed commands ---------------- */

  client.once('clientReady', () => {
    if (envKeys.length) {
      const a = auto();
      for (const k of envKeys) a[k] = fromEnv[k];
      save();
      console.log(`[erlc auto] loaded from .env: ${envKeys.join(', ')}`);
    }
    let running = false;
    setInterval(async () => {
      const a = auto();
      if (running || !a.enabled || !a.commands.length) return;
      if (Date.now() - a.lastRun < a.intervalMinutes * 60_000) return;
      running = true;
      try {
        const info = await serverInfo();
        if (!info.ok || !info.players) return; // only while the server is active
        // one command per run, in order: :h, then :m on the next run, then back to the first
        const idx = (a.nextIndex || 0) % a.commands.length;
        a.nextIndex = (idx + 1) % a.commands.length;
        a.lastRun = Date.now();
        save();
        await runCmd(a.commands[idx]);
      } catch (err) {
        console.error('[erlc auto]', err.message);
      } finally {
        running = false;
      }
    }, 30_000);
  });

  console.log(`[erlc auto] dashboard roles=${dashRoleIds.length || 'Administrator only'}`);
}

/* ================================================================== */
/* DIRECT MESSAGES (/dm)                                              */
/* ================================================================== */

/**
 * /dm member message [show_sender]
 *   Sends a member a private message from the bot, as a branded card.
 *   Management only (MGMT_ROLE_IDS or Administrator). Use \n in the message for a new line.
 *   Every DM is logged to the event log channel (EVENT_LOG_CHANNEL_ID) and the console.
 */
function setupDm(ctx) {
  console.log('[dm] /dm command loaded');
  commands.push(
    new SlashCommandBuilder()
      .setName('dm')
      .setDescription('Send a member a direct message from the bot (management only)')
      .addUserOption((o) => o.setName('member').setDescription('Who to message').setRequired(true))
      .addStringOption((o) =>
        o.setName('message').setDescription('The message (use \\n for a new line)').setRequired(true).setMaxLength(1800),
      )
      .addBooleanOption((o) =>
        o.setName('show_sender').setDescription('Show your name on the message (default: no, sent as the management team)'),
      )
      .toJSON(),
  );

  function buildDm(body, guildName, senderId) {
    const c = shell(cfg.color)
      .addTextDisplayComponents(text(`## Message from ${guildName}\n${body.split('\n').map((l) => `> ${l}`).join('\n')}`))
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(
        text(`-# ${senderId ? `Sent by <@${senderId}> on behalf of the management team.` : 'Sent by the management team.'} Replies to this bot are not read.`),
      );
    withFooter(c);
    c.addTextDisplayComponents(footerLine(Date.now()));
    return [c];
  }

  client.on('interactionCreate', async (i) => {
    if (!i.isChatInputCommand() || i.commandName !== 'dm') return;
    try {
      if (!isMgmt(i.member)) {
        return i.reply({ content: 'This command is restricted to management.', flags: EPHEMERAL });
      }
      const target = i.options.getUser('member', true);
      if (target.bot) return i.reply({ content: 'You cannot DM a bot.', flags: EPHEMERAL });
      const body = i.options.getString('message', true).replace(/\\n/g, '\n').trim();
      const showSender = i.options.getBoolean('show_sender') ?? false;

      await i.deferReply({ flags: EPHEMERAL });
      try {
        await target.send({
          components: buildDm(body, i.guild.name, showSender ? i.user.id : null),
          flags: V2,
          allowedMentions: { parse: [] },
        });
      } catch (err) {
        console.error(`[dm] ${target.id}: ${err.message}`);
        return i.editReply(`I could not DM <@${target.id}>. Their DMs are probably closed.`);
      }

      console.log(`[dm] ${i.user.tag} (${i.user.id}) messaged ${target.tag} (${target.id}): ${clean(body, 200)}`);
      ctx.logEvent?.(
        'Direct Message Sent',
        [
          `> **To:** <@${target.id}> · \`${target.id}\``,
          `> **By:** <@${i.user.id}>${showSender ? '' : ' (sent anonymously)'}`,
          `> **Message:**`,
          body
            .slice(0, 1500)
            .split('\n')
            .map((l) => `> ${l}`)
            .join('\n'),
        ],
        cfg.color,
      );
      return i.editReply(`Message sent to <@${target.id}>.`);
    } catch (err) {
      console.error('[dm]', err);
      const payload = { content: 'Something went wrong. Check the bot console.', flags: EPHEMERAL };
      if (i.deferred || i.replied) i.followUp(payload).catch(() => {});
      else i.reply(payload).catch(() => {});
    }
  });
}

/* ================================================================== */
/* GIVEAWAYS (/giveaway)                                              */
/* ================================================================== */

/**
 * /giveaway start prize duration [winners] [channel] [required_role] [description]
 * /giveaway end id        end a giveaway early and pick the winners now
 * /giveaway reroll id     pick new winner(s) from the entries
 * /giveaway list          see running giveaways
 *
 * Members press "Enter Giveaway" (press again to leave). Winners are picked automatically when time runs out,
 * even after a restart. Saved in state.json (keep it on a Railway Volume).
 *
 * .env (optional):
 *   GIVEAWAY_ROLE_IDS=id,id     roles that can run giveaways (management can always)
 *   GIVEAWAY_BANNER_URL=        banner for giveaway cards (falls back to BANNER_URL)
 */
function setupGiveaways(ctx) {
  const roleIds = [...new Set(env('GIVEAWAY_ROLE_IDS').match(/\d{17,20}/g) || [])];
  const banner = env('GIVEAWAY_BANNER_URL') || cfg.bannerUrl;
  const canHost = (m) => Boolean(m) && (isMgmt(m) || roleIds.some((id) => m.roles.cache.has(id)));
  const list = () => (state.giveaways ||= []);
  const findGw = (key) => {
    const k = String(key || '').trim().toLowerCase();
    return list().find((g) => g.id === k || g.messageId === k);
  };
  const quoteText = (s) => String(s).split('\n').map((l) => `> ${l}`).join('\n');
  const mentions = (ids) => ids.map((id) => `<@${id}>`).join(', ');

  function parseDuration(str) {
    const m = /^(\d+)\s*(m|h|d|w)$/i.exec(String(str || '').trim());
    if (!m) return null;
    return Number(m[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[m[2].toLowerCase()];
  }

  function pickWinners(g, count, exclude = []) {
    const guild = client.guilds.cache.get(cfg.guildId);
    const pool = g.entrants.filter((id) => !exclude.includes(id) && (!guild || guild.members.cache.has(id)));
    for (let k = pool.length - 1; k > 0; k--) {
      const j = Math.floor(Math.random() * (k + 1));
      [pool[k], pool[j]] = [pool[j], pool[k]];
    }
    return pool.slice(0, count);
  }

  function gwCard(g) {
    const lines = [`> **Hosted By:** <@${g.hostId}>`, `> **Winners:** ${g.winnersCount}`, `> **Entries:** ${g.entrants.length}`];
    if (g.requiredRoleId) lines.push(`> **Requirement:** <@&${g.requiredRoleId}>`);
    if (g.ended) {
      lines.push(`> **Ended:** <t:${unix(g.endedAt || g.endsAt)}:R>`);
      lines.push(`> **Winner${g.winners.length === 1 ? '' : 's'}:** ${g.winners.length ? mentions(g.winners) : '*Not enough entries*'}`);
    } else {
      lines.push(`> **Ends:** <t:${unix(g.endsAt)}:R> (<t:${unix(g.endsAt)}:f>)`);
    }

    const c = shell(g.ended ? 0x2b2d31 : cfg.color, banner)
      .addTextDisplayComponents(
        text(`## ${g.ended ? 'Giveaway Ended' : 'Giveaway'}\n### ${clean(g.prize, 200)}${g.description ? `\n${quoteText(g.description)}` : ''}`),
      )
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(text(lines.join('\n')))
      .addSeparatorComponents(divider())
      .addActionRowComponents(
        new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(`gw_enter_${g.id}`)
            .setLabel(g.ended ? 'Giveaway Ended' : 'Enter Giveaway')
            .setStyle(g.ended ? ButtonStyle.Secondary : ButtonStyle.Success)
            .setDisabled(Boolean(g.ended)),
        ),
      );
    withFooter(c);
    c.addTextDisplayComponents(text(`-# Giveaway ID: ${g.id}${g.ended ? '' : ' · Press the button again to leave'}`));
    return [c];
  }

  async function refreshGw(g) {
    try {
      const ch = await client.channels.fetch(g.channelId);
      const msg = await ch.messages.fetch(g.messageId);
      await msg.edit({ components: gwCard(g), flags: V2, allowedMentions: { parse: [] } });
    } catch (err) {
      console.error('[giveaway edit]', err.message);
    }
  }

  async function announce(g, winners, reroll = false) {
    try {
      const ch = await client.channels.fetch(g.channelId);
      const body = winners.length
        ? `${reroll ? 'New winner' + (winners.length === 1 ? '' : 's') + ' rerolled! ' : ''}Congratulations ${mentions(winners)}! You won **${clean(g.prize, 200)}**.\n> Please open a ticket to claim your prize.`
        : `No valid entries for **${clean(g.prize, 200)}**, so there are no winners.`;
      await ch.send({
        components: [
          ...(winners.length ? [text(mentions(winners))] : []),
          note(reroll ? 'Giveaway Rerolled' : 'Giveaway Winners', body, winners.length ? 0x2ecc71 : 0x2b2d31),
        ],
        flags: V2,
        allowedMentions: { users: winners },
        reply: { messageReference: g.messageId, failIfNotExists: false },
      });
    } catch (err) {
      console.error('[giveaway announce]', err.message);
    }
  }

  async function endGw(g) {
    if (g.ended) return;
    g.ended = true;
    g.endedAt = Date.now();
    g.winners = pickWinners(g, g.winnersCount);
    save();
    await refreshGw(g);
    await announce(g, g.winners);
    console.log(`[giveaway] ${g.id} ended. Winners: ${g.winners.join(', ') || 'none'}`);
  }

  commands.push(
    new SlashCommandBuilder()
      .setName('giveaway')
      .setDescription('Run giveaways')
      .addSubcommand((s) =>
        s
          .setName('start')
          .setDescription('Start a giveaway')
          .addStringOption((o) => o.setName('prize').setDescription('What are you giving away?').setRequired(true).setMaxLength(200))
          .addStringOption((o) => o.setName('duration').setDescription('How long, e.g. 30m, 12h, 3d, 1w').setRequired(true).setMaxLength(10))
          .addIntegerOption((o) => o.setName('winners').setDescription('Number of winners (default 1)').setMinValue(1).setMaxValue(20))
          .addChannelOption((o) =>
            o
              .setName('channel')
              .setDescription('Where to post it (default: this channel)')
              .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
          )
          .addRoleOption((o) => o.setName('required_role').setDescription('Only members with this role can enter'))
          .addStringOption((o) => o.setName('description').setDescription('Extra details (use \\n for a new line)').setMaxLength(500)),
      )
      .addSubcommand((s) =>
        s
          .setName('end')
          .setDescription('End a giveaway now and pick the winners')
          .addStringOption((o) => o.setName('id').setDescription('Giveaway ID (shown on the giveaway)').setRequired(true).setMaxLength(25)),
      )
      .addSubcommand((s) =>
        s
          .setName('reroll')
          .setDescription('Pick new winner(s) for an ended giveaway')
          .addStringOption((o) => o.setName('id').setDescription('Giveaway ID').setRequired(true).setMaxLength(25))
          .addIntegerOption((o) => o.setName('winners').setDescription('How many new winners (default 1)').setMinValue(1).setMaxValue(20)),
      )
      .addSubcommand((s) => s.setName('list').setDescription('See running giveaways'))
      .toJSON(),
  );

  client.on('interactionCreate', async (i) => {
    try {
      // ---- Enter / leave button ----
      if (i.isButton() && i.customId.startsWith('gw_enter_')) {
        const g = findGw(i.customId.slice('gw_enter_'.length));
        if (!g || g.ended) return i.reply({ content: 'This giveaway has ended.', flags: EPHEMERAL });
        if (g.requiredRoleId && !i.member.roles.cache.has(g.requiredRoleId)) {
          return i.reply({ content: `You need the <@&${g.requiredRoleId}> role to enter.`, flags: EPHEMERAL, allowedMentions: { parse: [] } });
        }
        const idx = g.entrants.indexOf(i.user.id);
        if (idx === -1) g.entrants.push(i.user.id);
        else g.entrants.splice(idx, 1);
        save();
        await i.update({ components: gwCard(g), flags: V2, allowedMentions: { parse: [] } });
        return i.followUp({
          content: idx === -1 ? `You entered the giveaway for **${clean(g.prize, 100)}**. Good luck!` : 'You left the giveaway.',
          flags: EPHEMERAL,
        });
      }

      if (!i.isChatInputCommand() || i.commandName !== 'giveaway') return;
      if (!canHost(i.member)) return i.reply({ content: 'You do not have permission to run giveaways.', flags: EPHEMERAL });
      const sub = i.options.getSubcommand();

      if (sub === 'start') {
        const ms = parseDuration(i.options.getString('duration', true));
        if (!ms) return i.reply({ content: 'Invalid duration. Use something like `30m`, `12h`, `3d` or `1w`.', flags: EPHEMERAL });
        if (ms < 60_000 || ms > 30 * 86_400_000) {
          return i.reply({ content: 'A giveaway must last between 1 minute and 30 days.', flags: EPHEMERAL });
        }
        const target = i.options.getChannel('channel') ?? i.channel;
        if (!target?.isTextBased()) return i.reply({ content: 'I cannot post in that channel.', flags: EPHEMERAL });

        await i.deferReply({ flags: EPHEMERAL });
        const g = {
          id: randomBytes(3).toString('hex'),
          channelId: target.id,
          messageId: null,
          prize: i.options.getString('prize', true).trim(),
          description: (i.options.getString('description') || '').replace(/\\n/g, '\n').trim(),
          winnersCount: i.options.getInteger('winners') ?? 1,
          requiredRoleId: i.options.getRole('required_role')?.id || null,
          hostId: i.user.id,
          endsAt: Date.now() + ms,
          entrants: [],
          winners: [],
          ended: false,
        };
        try {
          const msg = await target.send({ components: gwCard(g), flags: V2, allowedMentions: { parse: [] } });
          g.messageId = msg.id;
        } catch (err) {
          console.error('[giveaway start]', err.message);
          return i.editReply('I could not post the giveaway. Check my permissions in that channel.');
        }
        list().push(g);
        save();
        console.log(`[giveaway] ${i.user.tag} started ${g.id}: ${g.prize}`);
        return i.editReply(`Giveaway \`${g.id}\` started in ${target}. It ends <t:${unix(g.endsAt)}:R>.`);
      }

      if (sub === 'end') {
        const g = findGw(i.options.getString('id', true));
        if (!g) return i.reply({ content: 'No giveaway found with that ID.', flags: EPHEMERAL });
        if (g.ended) return i.reply({ content: 'That giveaway has already ended. Use `/giveaway reroll` to pick new winners.', flags: EPHEMERAL });
        await i.deferReply({ flags: EPHEMERAL });
        await endGw(g);
        return i.editReply(`Giveaway \`${g.id}\` ended. ${g.winners.length ? `Winners: ${mentions(g.winners)}` : 'There were not enough entries.'}`);
      }

      if (sub === 'reroll') {
        const g = findGw(i.options.getString('id', true));
        if (!g) return i.reply({ content: 'No giveaway found with that ID.', flags: EPHEMERAL });
        if (!g.ended) return i.reply({ content: 'That giveaway is still running. Use `/giveaway end` first.', flags: EPHEMERAL });
        const fresh = pickWinners(g, i.options.getInteger('winners') ?? 1, g.winners);
        if (!fresh.length) return i.reply({ content: 'There is nobody left to pick from.', flags: EPHEMERAL });
        await i.deferReply({ flags: EPHEMERAL });
        g.winners = [...g.winners, ...fresh];
        save();
        await refreshGw(g);
        await announce(g, fresh, true);
        return i.editReply(`Rerolled: ${mentions(fresh)}.`);
      }

      if (sub === 'list') {
        const running = list().filter((g) => !g.ended);
        const body = running.length
          ? running
              .map((g) => `> \`${g.id}\` · **${clean(g.prize, 80)}** · ${g.entrants.length} entries · ends <t:${unix(g.endsAt)}:R> · <#${g.channelId}>`)
              .join('\n')
          : '> There are no running giveaways.';
        return i.reply({ components: [note('Running Giveaways', body.replace(/^> /, ''))], flags: V2 | EPHEMERAL, allowedMentions: { parse: [] } });
      }
    } catch (err) {
      console.error('[giveaway]', err);
      const payload = { content: 'Something went wrong. Check the bot console.', flags: EPHEMERAL };
      if (i.deferred || i.replied) i.followUp(payload).catch(() => {});
      else if (i.isRepliable()) i.reply(payload).catch(() => {});
    }
  });

  /* ---------------- /giveaway-entries ---------------- */

  commands.push(
    new SlashCommandBuilder()
      .setName('giveaway-entries')
      .setDescription('See who entered a giveaway')
      .addStringOption((o) =>
        o.setName('giveaway').setDescription('Pick the giveaway').setRequired(true).setAutocomplete(true).setMaxLength(100),
      )
      .toJSON(),
  );

  client.on('interactionCreate', async (i) => {
    try {
      // dropdown of giveaways while typing (running ones first)
      if (i.isAutocomplete() && i.commandName === 'giveaway-entries') {
        const typed = String(i.options.getFocused() || '').toLowerCase();
        const choices = [...list()]
          .sort((a, b) => Number(a.ended) - Number(b.ended) || b.endsAt - a.endsAt)
          .filter((g) => !typed || g.id.includes(typed) || g.prize.toLowerCase().includes(typed))
          .slice(0, 25)
          .map((g) => {
            const label = `${g.ended ? '[Ended] ' : ''}${g.prize} · ${g.entrants.length} entr${g.entrants.length === 1 ? 'y' : 'ies'} · ${g.id}`;
            return { name: label.length > 100 ? `${label.slice(0, 97)}...` : label, value: g.id };
          });
        if (!choices.length) {
          choices.push({
            name: list().length ? 'No giveaway matches that search' : 'No giveaways saved yet. Start one with /giveaway start',
            value: 'none',
          });
        }
        return i.respond(choices).catch(() => {});
      }

      if (!i.isChatInputCommand() || i.commandName !== 'giveaway-entries') return;
      if (!canHost(i.member)) return i.reply({ content: 'You do not have permission to view giveaway entries.', flags: EPHEMERAL });
      const g = findGw(i.options.getString('giveaway', true));
      if (!g) {
        return i.reply({
          content: list().length
            ? 'No giveaway found. Pick one from the list.'
            : 'The bot has no saved giveaways. Giveaways started before the Railway Volume was attached, or by another copy of the bot, are not saved here. Start a new one with `/giveaway start`.',
          flags: EPHEMERAL,
        });
      }

      const guild = client.guilds.cache.get(cfg.guildId);
      const lines = g.entrants.map(
        (id, n) => `${n + 1}. <@${id}>${guild && !guild.members.cache.has(id) ? ' *(left the server)*' : ''}${g.winners.includes(id) ? ' **(winner)**' : ''}`,
      );
      const head =
        `## Giveaway Entries\n### ${clean(g.prize, 200)}\n` +
        `> **Status:** ${g.ended ? `Ended <t:${unix(g.endedAt || g.endsAt)}:R>` : `Running, ends <t:${unix(g.endsAt)}:R>`}\n` +
        `> **Entries:** ${g.entrants.length} · **Winners:** ${g.winnersCount}\n` +
        `> **Giveaway:** [jump to message](https://discord.com/channels/${cfg.guildId}/${g.channelId}/${g.messageId}) · ID \`${g.id}\``;

      // split long lists over several cards (Discord limits text per message)
      const pages = [];
      let cur = '';
      for (const l of lines) {
        if ((cur + l).length > 3000) {
          pages.push(cur);
          cur = '';
        }
        cur += `${l}\n`;
      }
      if (cur) pages.push(cur);
      if (!pages.length) pages.push('*Nobody has entered yet.*');

      const card = (body, n) =>
        shell(cfg.color, '')
          .addTextDisplayComponents(text(n === 0 ? head : `-# Entries, page ${n + 1} of ${pages.length}`))
          .addSeparatorComponents(divider())
          .addTextDisplayComponents(text(body))
          .addSeparatorComponents(divider())
          .addTextDisplayComponents(footerLine(Date.now()));

      await i.reply({ components: [card(pages[0], 0)], flags: V2 | EPHEMERAL, allowedMentions: { parse: [] } });
      for (let n = 1; n < Math.min(pages.length, 10); n++) {
        await i.followUp({ components: [card(pages[n], n)], flags: V2 | EPHEMERAL, allowedMentions: { parse: [] } });
      }
    } catch (err) {
      console.error('[giveaway entries]', err);
      if (i.isRepliable() && !i.replied && !i.deferred) i.reply({ content: 'Something went wrong. Check the bot console.', flags: EPHEMERAL }).catch(() => {});
    }
  });

  // ends giveaways on time (checked every 10 seconds, also catches up after a restart)
  client.once('clientReady', () => {
    let busy = false;
    setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        const now = Date.now();
        for (const g of list().filter((x) => !x.ended && x.endsAt <= now)) await endGw(g);
        // forget giveaways that ended more than 30 days ago
        const before = list().length;
        state.giveaways = list().filter((g) => !g.ended || now - (g.endedAt || g.endsAt) < 30 * 86_400_000);
        if (state.giveaways.length !== before) save();
      } catch (err) {
        console.error('[giveaway timer]', err.message);
      } finally {
        busy = false;
      }
    }, 10_000);
  });
}

/* ================================================================== */
/* INVITE TRACKER (/invites, /invites-leaderboard)                    */
/* ================================================================== */

/**
 * Works out which invite every new member used, and keeps a count per inviter:
 *   Joins  - members who joined with their invites (since tracking started)
 *   Left   - of those, how many left again
 *   Fake   - joins from accounts younger than INVITE_FAKE_DAYS (default 7) days
 *   Earlier - uses of their invites before tracking started (counted once, at first start)
 *   Total  = Joins + Earlier - Left - Fake
 *
 * The bot needs the Manage Server permission to see invites.
 * .env (optional): INVITE_FAKE_DAYS=7
 */
function setupInvites(ctx) {
  const fakeDays = Math.max(0, Number(env('INVITE_FAKE_DAYS')) || 7);
  const inv = () => {
    const s = (state.invites ||= {});
    s.members ||= {};
    s.counts ||= {};
    return s;
  };
  const countsFor = (id) => {
    const c = inv().counts;
    return (c[id] ||= { joins: 0, left: 0, fake: 0, earlier: 0 });
  };
  const total = (c) => Math.max(0, (c.joins || 0) + (c.earlier || 0) - (c.left || 0) - (c.fake || 0));

  const cache = new Map(); // code -> { uses, inviterId }
  let vanityUses = null;
  let warned = false;

  async function snapshot(guild) {
    const invites = await guild.invites.fetch();
    const map = new Map();
    for (const x of invites.values()) map.set(x.code, { uses: x.uses ?? 0, inviterId: x.inviter?.id ?? null });
    let vanity = null;
    if (guild.vanityURLCode) vanity = await guild.fetchVanityData().then((v) => v.uses).catch(() => null);
    return { map, vanity };
  }

  client.once('clientReady', async () => {
    try {
      const guild = await client.guilds.fetch(cfg.guildId);
      const snap = await snapshot(guild);
      for (const [k, v] of snap.map) cache.set(k, v);
      vanityUses = snap.vanity;
      // first run: credit everyone for the invite uses that already exist
      const s = inv();
      if (!s.seeded) {
        for (const v of snap.map.values()) if (v.inviterId && v.uses) countsFor(v.inviterId).earlier += v.uses;
        s.seeded = true;
        save();
      }
      console.log(`[invites] tracking ${cache.size} invite links`);
    } catch (err) {
      console.error(`[invites] could not read invites (${err.message}). Give the bot the Manage Server permission.`);
      warned = true;
    }
  });

  client.on('inviteCreate', (x) => {
    if (x.guild?.id === cfg.guildId) cache.set(x.code, { uses: x.uses ?? 0, inviterId: x.inviter?.id ?? null });
  });
  client.on('inviteDelete', (x) => {
    if (x.guild?.id === cfg.guildId) setTimeout(() => cache.delete(x.code), 5_000); // let a join that used it up be matched first
  });

  client.on('guildMemberAdd', async (m) => {
    try {
      if (m.guild.id !== cfg.guildId || m.user.bot) return;
      let snap;
      try {
        snap = await snapshot(m.guild);
      } catch (err) {
        if (!warned) console.error(`[invites] ${err.message}. Give the bot the Manage Server permission.`);
        warned = true;
        return;
      }

      let inviterId = null;
      let code = null;
      for (const [k, v] of snap.map) {
        if (v.uses > (cache.get(k)?.uses ?? 0)) {
          inviterId = v.inviterId;
          code = k;
          break;
        }
      }
      if (!code) {
        // a one-use / max-use invite disappears when it is used up
        for (const [k, v] of cache) {
          if (!snap.map.has(k)) {
            inviterId = v.inviterId;
            code = k;
            break;
          }
        }
      }
      if (!code && snap.vanity !== null && vanityUses !== null && snap.vanity > vanityUses) code = 'vanity';
      cache.clear();
      for (const [k, v] of snap.map) cache.set(k, v);
      vanityUses = snap.vanity;

      const s = inv();
      const prev = s.members[m.id];
      const fake = Date.now() - m.user.createdTimestamp < fakeDays * 86_400_000;

      if (prev && prev.inviterId && prev.inviterId === inviterId && prev.left) {
        // same person rejoining through the same inviter: undo the "left" instead of counting a new join
        const c = countsFor(inviterId);
        c.left = Math.max(0, c.left - 1);
      } else if (inviterId && inviterId !== m.id) {
        const c = countsFor(inviterId);
        c.joins++;
        if (fake) c.fake++;
      }
      s.members[m.id] = { inviterId, code, at: Date.now(), fake, left: false };
      save();

      if (inviterId) {
        const c = countsFor(inviterId);
        ctx.logEvent?.(
          'Invite Used',
          [
            `> **Member:** <@${m.id}>${fake ? ' *(new account, counted as fake)*' : ''}`,
            `> **Invited By:** <@${inviterId}> · \`${code}\``,
            `> **Their Invites:** ${total(c)}`,
          ],
          cfg.color,
        );
      }
    } catch (err) {
      console.error('[invites join]', err.message);
    }
  });

  client.on('guildMemberRemove', (m) => {
    try {
      if (m.guild.id !== cfg.guildId) return;
      const rec = inv().members[m.id];
      if (!rec || !rec.inviterId || rec.left) return;
      rec.left = true;
      if (!rec.fake) countsFor(rec.inviterId).left++; // fake joins are already not counted
      save();
    } catch (err) {
      console.error('[invites leave]', err.message);
    }
  });

  commands.push(
    new SlashCommandBuilder()
      .setName('invites')
      .setDescription('See how many people someone has invited')
      .addUserOption((o) => o.setName('member').setDescription('Member to check (default: you)'))
      .toJSON(),
    new SlashCommandBuilder().setName('invites-leaderboard').setDescription('Top inviters in the server').toJSON(),
  );

  client.on('interactionCreate', async (i) => {
    if (!i.isChatInputCommand() || (i.commandName !== 'invites' && i.commandName !== 'invites-leaderboard')) return;
    try {
      if (i.commandName === 'invites') {
        const user = i.options.getUser('member') || i.user;
        const c = inv().counts[user.id] || { joins: 0, left: 0, fake: 0, earlier: 0 };
        const rec = inv().members[user.id];
        const lines = [
          `> **Total Invites:** ${total(c)}`,
          `> **Joined:** ${c.joins || 0} · **Left:** ${c.left || 0} · **Fake:** ${c.fake || 0} · **Before Tracking:** ${c.earlier || 0}`,
        ];
        if (rec?.inviterId) lines.push(`> **Invited By:** <@${rec.inviterId}>`);
        else if (rec?.code === 'vanity') lines.push('> **Joined With:** the server vanity link');
        const c2 = shell(cfg.color, '');
        avatarSection(c2, user.displayAvatarURL({ extension: 'png', size: 256 }), text(`## ${clean(user.username, 32)}'s Invites`), text(lines.join('\n')));
        c2.addSeparatorComponents(divider()).addTextDisplayComponents(footerLine(Date.now()));
        return i.reply({ components: [c2], flags: V2, allowedMentions: { parse: [] } });
      }

      const rows = Object.entries(inv().counts)
        .map(([id, c]) => ({ id, n: total(c), c }))
        .filter((r) => r.n > 0)
        .sort((a, b) => b.n - a.n);
      const top = rows.slice(0, 10);
      const body = top.length
        ? top.map((r, n) => `> **${n + 1}.** <@${r.id}> · **${r.n}** invite${r.n === 1 ? '' : 's'} (${r.c.left || 0} left, ${r.c.fake || 0} fake)`).join('\n')
        : '> Nobody has invited anyone yet.';
      const mine = rows.findIndex((r) => r.id === i.user.id);
      const c = shell(cfg.color, '')
        .addTextDisplayComponents(text(`## Top Inviters\n${body}${mine >= 0 ? `\n\n-# Your rank: #${mine + 1}` : ''}`))
        .addSeparatorComponents(divider())
        .addTextDisplayComponents(footerLine(Date.now()));
      return i.reply({ components: [c], flags: V2, allowedMentions: { parse: [] } });
    } catch (err) {
      console.error('[invites]', err);
      if (!i.replied) i.reply({ content: 'Something went wrong. Check the bot console.', flags: EPHEMERAL }).catch(() => {});
    }
  });
}

/* ================================================================== */
/* ROLEPLAY LOG (in-game ;rplog)                                       */
/* ================================================================== */

/**
 * In-game (ER:LC chat):
 *   ;rplog <player>, <rp type>, <duration>     e.g.  ;rplog xmas, roadwork, 30m   (part of a name is fine)
 *   ;rpend <player>                              ends an RP early (the player, whoever logged it, or staff)
 *   Durations: 30m, 1h, 1h30m, or a plain number of minutes.
 *
 * The log is posted to RPLOG_CHANNEL_ID and the player gets an in-game PM.
 * When the time is up the player gets a PM and the channel is told.
 * If the player leaves the game first, the channel is told it ended early.
 *
 * How the bot hears ;rplog: ER:LC sends every chat message that starts with ; to the
 * "Event Webhook" URL in your private server settings. This bot runs a small web server for that
 * (Railway: Settings > Networking > Generate Domain, then paste https://<domain>/erlc/events in-game).
 * Backup with no webhook:  :log rplog xmas, roadwork, 30m   (read from the command logs).
 *
 * .env:
 *   RPLOG_CHANNEL_ID=            channel for the RP logs
 *   RPLOG_STAFF_ONLY=false       true = only in-game staff (helper and up) can log RPs
 *   RPLOG_MAX_MINUTES=180        longest RP that can be logged
 *   RPLOG_STAFF_ROLE_IDS=        Discord roles that can use /rplog start|end|history (management always can)
 *
 * Discord:
 *   /rplog active                       everyone: what is running now (private reply)
 *   /rplog start player type duration   staff: log one from Discord (player must be in the server)
 *   /rplog end player                   staff: end one early (the player gets a PM)
 *   /rplog history [player]             staff: the last 7 days
 *   PORT                         set by Railway automatically (defaults to 3000)
 */
function setupRpLog(ctx) {
  const http = require('http');
  const crypto = require('crypto');

  const channelId = (env('RPLOG_CHANNEL_ID').match(/\d{17,20}/) || [])[0] || '';
  const staffOnly = env('RPLOG_STAFF_ONLY').toLowerCase() === 'true';
  const maxMinutes = Math.min(1440, Math.max(5, parseInt(env('RPLOG_MAX_MINUTES', '180'), 10) || 180));
  const port = Number(process.env.PORT) || 3000;

  const list = () => (state.rplogs ||= []);
  const run = (command) => (erlcRunCmd ? erlcRunCmd(command, true) : erlcCommand(command).catch((err) => console.error(`[rplog] "${command}" failed: ${err.message}`)));
  const safe = (s, n = 60) => clean(s, n).replace(/[*_~|>#\\]/g, '');
  const lower = (s) => String(s || '').toLowerCase();
  const samePlayer = (a, b) => (a.id && b.id ? a.id === b.id : lower(a.name) === lower(b.name));

  function parseRpDuration(s) {
    const t = lower(s).replace(/\s+/g, '');
    if (/^\d+$/.test(t)) return Number(t) * 60_000;
    const m = /^(?:(\d+)h(?:ours?|rs?)?)?(?:(\d+)m(?:ins?|inutes?)?)?$/.exec(t);
    if (!m || (!m[1] && !m[2])) return null;
    return (Number(m[1] || 0) * 60 + Number(m[2] || 0)) * 60_000;
  }

  function findPlayer(players, query) {
    const q = lower(query).replace(/^@/, '').trim();
    if (!q) return {};
    const exact = players.filter((p) => lower(p.name) === q);
    if (exact.length) return { p: exact[0] };
    for (const test of [(n) => n.startsWith(q), (n) => n.includes(q)]) {
      const hits = players.filter((p) => test(lower(p.name)));
      if (hits.length === 1) return { p: hits[0] };
      if (hits.length > 1) return { many: hits };
    }
    return {};
  }

  /* ---------------- Discord cards ---------------- */

  const reasonText = (e) =>
    e.endReason === 'time'
      ? 'Time is up'
      : e.endReason === 'left'
        ? 'Player left the game'
        : e.endedByDiscordId
          ? `Ended early by <@${e.endedByDiscordId}> (Discord)`
          : `Ended early by \`${safe(e.endedBy || 'staff', 40)}\``;

  function logCard(e) {
    const status = e.ended ? `Ended · ${reasonText(e)}` : `Active, ends <t:${unix(e.endsAt)}:R>`;
    return shell(e.ended ? 0x7f8c8d : cfg.color, '')
      .addTextDisplayComponents(
        text(
          '## Roleplay Log\n' +
            fieldBlock([
              ['Player', `\`${safe(e.player.name, 40)}\``],
              ['Roleplay', safe(e.type, 60)],
              ['Duration', fmtDur(e.endsAt - e.startedAt)],
              ['Started', `<t:${unix(e.startedAt)}:f>`],
              ['Status', status],
              ['Logged By', e.by.discordId ? `<@${e.by.discordId}> (Discord)` : `\`${safe(e.by.name, 40)}\``],
            ]),
        ),
      )
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(footerLine(e.startedAt));
  }

  function endCard(e) {
    return shell(e.endReason === 'left' ? 0xc0392b : cfg.color, '')
      .addTextDisplayComponents(
        text(
          '## Roleplay Ended\n' +
            fieldBlock([
              ['Player', `\`${safe(e.player.name, 40)}\``],
              ['Roleplay', safe(e.type, 60)],
              ['Reason', reasonText(e)],
              ['Lasted', fmtDur(e.endedAt - e.startedAt)],
            ]),
        ),
      )
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(footerLine(e.endedAt));
  }

  async function logChannel() {
    if (!channelId) return null;
    try {
      return await client.channels.fetch(channelId);
    } catch (err) {
      console.error(`[rplog] cannot open RPLOG_CHANNEL_ID: ${err.message}`);
      return null;
    }
  }

  /* ---------------- start / end ---------------- */

  async function finish(e, reason, byName = null, byDiscordId = null) {
    if (e.ended) return;
    e.ended = true;
    e.endedAt = Date.now();
    e.endReason = reason;
    e.endedBy = byName;
    e.endedByDiscordId = byDiscordId;
    save();
    console.log(`[rplog] ${e.player.name} ${e.type} ended (${reason})`);

    if (reason === 'time') run(`:pm ${e.player.name} Your ${safe(e.type, 40)} roleplay has ended. Time is up.`);
    if (reason === 'ended') run(`:pm ${e.player.name} Your ${safe(e.type, 40)} roleplay was ended by ${safe(byName, 30)}.`);

    const ch = await logChannel();
    if (!ch) return;
    if (e.messageId) {
      const msg = await ch.messages.fetch(e.messageId).catch(() => null);
      if (msg) await msg.edit({ components: [logCard(e)], flags: V2, allowedMentions: { parse: [] } }).catch(() => {});
    }
    await ch
      .send({
        components: [endCard(e)],
        flags: V2,
        allowedMentions: { parse: [] },
        ...(e.messageId ? { reply: { messageReference: e.messageId, failIfNotExists: false } } : {}),
      })
      .catch((err) => console.error(`[rplog] could not post the end log: ${err.message}`));
  }

  // starts an RP (used by ;rplog in-game and /rplog start on Discord). Returns { e } or { error }.
  async function startRp(player, type, ms, by) {
    const already = list().find((x) => !x.ended && samePlayer(x.player, player));
    if (already) return { error: `${player.name} already has an active ${safe(already.type, 30)} roleplay. End it first with ;rpend ${player.name}` };
    if (list().filter((x) => !x.ended).length >= 50) return { error: 'Too many roleplays are active right now. Try again later.' };

    const now = Date.now();
    const e = {
      id: crypto.randomBytes(3).toString('hex'),
      player,
      type: clean(type, 60),
      startedAt: now,
      endsAt: now + ms,
      by,
      channelId,
      messageId: null,
      ended: false,
    };
    list().push(e);
    save();
    console.log(`[rplog] ${player.name} ${e.type} started for ${fmtDur(ms)} by ${by.name}`);

    run(`:pm ${player.name} Your ${safe(e.type, 40)} roleplay is logged for ${fmtDur(ms)}. You will get a message when it ends.`);

    const ch = await logChannel();
    if (ch) {
      const msg = await ch
        .send({ components: [logCard(e)], flags: V2, allowedMentions: { parse: [] } })
        .catch((err) => console.error(`[rplog] could not post the log: ${err.message}`));
      if (msg) {
        e.messageId = msg.id;
        save();
      }
    }
    return { e };
  }

  const lastUse = new Map(); // anti-spam: one command per player every 5 seconds

  async function handle(raw, issuer, source) {
    const m = /^[;:]?\s*(?:log\s+;?\s*)?(rplog|rpend)\b\s*(.*)$/i.exec(String(raw || '').trim());
    if (!m) return;
    const cmd = m[1].toLowerCase();
    const args = m[2].trim();

    const readServer = async (maxAge) => {
      try {
        return await getFull(maxAge);
      } catch (err) {
        if (err.status === 422 || err.code === 3002) return { players: [], staff: null };
        console.error(`[rplog] could not read the server: ${err.message}`);
        return null;
      }
    };
    // the log watcher keeps a fresh player list, so use it straight away (no wait on ER:LC).
    // Only ask ER:LC again if the sender is not in it (joined a few seconds ago).
    const inList = (f) => f.players.some((p) => (issuer?.id && p.id === Number(issuer.id)) || (issuer?.name && lower(p.name) === lower(issuer.name)));
    let full = await readServer(60_000);
    if (!full) return;
    if (!inList(full)) full = (await readServer(0)) || full;
    let players = full.players;

    // who typed it
    issuer = { name: issuer?.name && issuer.name !== 'Unknown' ? String(issuer.name) : null, id: Number(issuer?.id) || null };
    const issuerInGame = players.find((p) => (issuer.id && p.id === issuer.id) || (issuer.name && lower(p.name) === lower(issuer.name)));
    if (issuerInGame) issuer = { name: issuerInGame.name, id: issuerInGame.id };
    else if (!issuer.name && issuer.id) issuer.name = await robloxName(issuer.id);
    const knownIssuer = Boolean(issuer.name);
    if (!knownIssuer) {
      console.warn(`[rplog] could not tell who sent "${clean(raw, 100)}" (${source}). It still runs, but errors cannot be PMed back.`);
      issuer.name = 'In-game';
    }
    const tell = (msg) => (knownIssuer ? run(`:pm ${issuer.name} ${msg}`) : console.log(`[rplog] (not sent, sender unknown) ${msg}`));
    const isStaff = rankFor(issuer.id, issuerInGame, full.staff) !== 'Member';

    const key = knownIssuer ? lower(issuer.name) : lower(raw);
    if (Date.now() - (lastUse.get(key) || 0) < 5_000) return;
    lastUse.set(key, Date.now());
    console.log(`[rplog] ${issuer.name}: ${clean(raw, 120)} (${source})`);

    /* ---- ;rpend <player> ---- */
    if (cmd === 'rpend') {
      const active = list().filter((e) => !e.ended);
      let e;
      if (args) {
        const q = lower(args).replace(/^@/, '');
        e = active.find((x) => lower(x.player.name) === q) || active.find((x) => lower(x.player.name).startsWith(q)) || active.find((x) => lower(x.player.name).includes(q));
      } else {
        e = active.find((x) => samePlayer(x.player, issuer)) || active.find((x) => samePlayer(x.by, issuer));
      }
      if (!e) return tell(args ? `No active roleplay found for "${safe(args, 30)}".` : 'You have no active roleplay. Use ;rpend <player>.');
      if (!isStaff && !samePlayer(e.player, issuer) && !samePlayer(e.by, issuer)) {
        return tell('Only the player, whoever logged it, or staff can end this roleplay.');
      }
      await finish(e, 'ended', issuer.name);
      if (!samePlayer(e.player, issuer)) tell(`Ended ${e.player.name}'s ${safe(e.type, 40)} roleplay.`);
      return;
    }

    /* ---- ;rplog <player>, <type>, <duration> ---- */
    if (staffOnly && !isStaff) return tell('Only staff can log roleplays.');

    let parts = args.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length < 3) {
      // also accept  ;rplog xmas roadwork 30m
      const words = args.split(/\s+/).filter(Boolean);
      if (words.length >= 3) parts = [words[0], words.slice(1, -1).join(' '), words[words.length - 1]];
    }
    if (parts.length < 3) return tell('Usage: ;rplog <player>, <rp type>, <duration>   e.g. ;rplog john, roadwork, 30m');
    const [who, type, durText] = [parts[0], parts.slice(1, -1).join(', '), parts[parts.length - 1]];

    const ms = parseRpDuration(durText);
    if (!ms || ms < 60_000) return tell(`"${safe(durText, 20)}" is not a valid time. Use 30m, 1h or 1h30m.`);
    if (ms > maxMinutes * 60_000) return tell(`The longest roleplay you can log is ${fmtDur(maxMinutes * 60_000)}.`);

    let target = ['me', 'self', 'myself'].includes(lower(who)) ? { p: issuerInGame } : findPlayer(players, who);
    if (!target.p && !target.many) {
      // not in the saved list: check ER:LC once more in case they just joined
      const fresh = await readServer(0);
      if (fresh) {
        players = fresh.players;
        target = findPlayer(players, who);
      }
    }
    if (target.many) return tell(`Several players match "${safe(who, 20)}": ${target.many.slice(0, 3).map((p) => p.name).join(', ')}. Type more of the name.`);
    if (!target.p) return tell(`No player named "${safe(who, 20)}" is in the server.`);
    const player = { name: target.p.name, id: target.p.id };

    const res = await startRp(player, type, ms, issuer);
    if (res.error) return tell(res.error);
    if (!samePlayer(player, issuer)) tell(`Logged ${player.name}'s ${safe(res.e.type, 40)} roleplay for ${fmtDur(ms)}.`);
  }

  /* ---------------- Discord: /rplog active | start | end | history ---------------- */

  const staffRoleIds = [...new Set(env('RPLOG_STAFF_ROLE_IDS').match(/\d{17,20}/g) || [])];
  const isRpStaff = (m) => Boolean(m) && (isMgmt(m) || staffRoleIds.some((id) => m.roles.cache.has(id)));

  commands.push(
    new SlashCommandBuilder()
      .setName('rplog')
      .setDescription('In-game roleplay logs')
      .addSubcommand((s) => s.setName('active').setDescription('See every roleplay running right now'))
      .addSubcommand((s) =>
        s
          .setName('start')
          .setDescription('Log a roleplay for a player in the server (staff)')
          .addStringOption((o) => o.setName('player').setDescription('Player in the server').setRequired(true).setAutocomplete(true).setMaxLength(40))
          .addStringOption((o) => o.setName('type').setDescription('What the roleplay is, e.g. roadwork').setRequired(true).setMaxLength(60))
          .addStringOption((o) => o.setName('duration').setDescription('30m, 1h, 1h30m or minutes').setRequired(true).setMaxLength(12)),
      )
      .addSubcommand((s) =>
        s
          .setName('end')
          .setDescription('End a running roleplay early (staff)')
          .addStringOption((o) => o.setName('player').setDescription('Player with a running roleplay').setRequired(true).setAutocomplete(true).setMaxLength(40)),
      )
      .addSubcommand((s) =>
        s
          .setName('history')
          .setDescription('Roleplays from the last 7 days (staff)')
          .addStringOption((o) => o.setName('player').setDescription('Only this player (part of the name is fine)').setMaxLength(40)),
      )
      .toJSON(),
  );

  const left = (e) => `<t:${unix(e.endsAt)}:R>`;

  client.on('interactionCreate', async (i) => {
    try {
      if (i.isAutocomplete() && i.commandName === 'rplog') {
        const sub = i.options.getSubcommand(false);
        const typed = lower(i.options.getFocused());
        let names = [];
        if (sub === 'end') {
          names = list().filter((e) => !e.ended).map((e) => ({ name: `${e.player.name} · ${clean(e.type, 40)}`, value: e.player.name }));
        } else {
          try {
            names = (await getFull(15_000)).players.map((p) => ({ name: p.name, value: p.name }));
          } catch {
            names = [];
          }
        }
        return i
          .respond(names.filter((n) => !typed || lower(n.name).includes(typed)).slice(0, 25).map((n) => ({ name: n.name.slice(0, 100), value: n.value.slice(0, 100) })))
          .catch(() => {});
      }
      if (!i.isChatInputCommand() || i.commandName !== 'rplog') return;
      const sub = i.options.getSubcommand();

      if (sub === 'active') {
        const active = list().filter((e) => !e.ended).sort((a, b) => a.endsAt - b.endsAt);
        const body = active.length
          ? active
              .slice(0, 25)
              .map((e) => `> **${safe(e.player.name, 40)}** · ${safe(e.type, 40)} · ends ${left(e)}`)
              .join('\n')
          : '*No roleplays are running right now.*';
        const card = shell(cfg.color, '')
          .addTextDisplayComponents(text(`## Active Roleplays\n-# ${active.length} running\n\n${body}`))
          .addSeparatorComponents(divider())
          .addTextDisplayComponents(footerLine(Date.now()));
        return i.reply({ components: [card], flags: V2 | EPHEMERAL, allowedMentions: { parse: [] } });
      }

      if (!isRpStaff(i.member)) return i.reply({ content: 'Only staff can use this.', flags: EPHEMERAL });
      const by = { name: `${i.member.displayName} (Discord)`, id: null, discordId: i.user.id };

      if (sub === 'start') {
        await i.deferReply({ flags: EPHEMERAL });
        const ms = parseRpDuration(i.options.getString('duration', true));
        if (!ms || ms < 60_000) return i.editReply('That is not a valid time. Use 30m, 1h, 1h30m or a number of minutes.');
        if (ms > maxMinutes * 60_000) return i.editReply(`The longest roleplay you can log is ${fmtDur(maxMinutes * 60_000)}.`);
        let players;
        try {
          players = (await getFull(5_000)).players;
        } catch (err) {
          return i.editReply(err.status === 422 || err.code === 3002 ? 'The server is empty right now.' : erlcHint(err));
        }
        const who = i.options.getString('player', true);
        const t = findPlayer(players, who);
        if (t.many) return i.editReply(`Several players match "${safe(who, 20)}": ${t.many.slice(0, 5).map((p) => p.name).join(', ')}.`);
        if (!t.p) return i.editReply(`No player named "${safe(who, 20)}" is in the server.`);
        const res = await startRp({ name: t.p.name, id: t.p.id }, i.options.getString('type', true), ms, by);
        if (res.error) return i.editReply(res.error.replace(/;rpend/g, '/rplog end or ;rpend'));
        return i.editReply(`Logged **${safe(t.p.name, 40)}**'s ${safe(res.e.type, 60)} roleplay for ${fmtDur(ms)}. It ends ${left(res.e)}.`);
      }

      if (sub === 'end') {
        const q = lower(i.options.getString('player', true)).replace(/^@/, '');
        const active = list().filter((e) => !e.ended);
        const e = active.find((x) => lower(x.player.name) === q) || active.find((x) => lower(x.player.name).startsWith(q)) || active.find((x) => lower(x.player.name).includes(q));
        if (!e) return i.reply({ content: 'No running roleplay found for that player.', flags: EPHEMERAL });
        await i.deferReply({ flags: EPHEMERAL });
        await finish(e, 'ended', i.member.displayName, i.user.id);
        return i.editReply(`Ended **${safe(e.player.name, 40)}**'s ${safe(e.type, 60)} roleplay. They were told in-game.`);
      }

      if (sub === 'history') {
        const q = lower(i.options.getString('player') || '');
        const rows = list()
          .filter((e) => !q || lower(e.player.name).includes(q))
          .sort((a, b) => b.startedAt - a.startedAt)
          .slice(0, 20);
        const status = (e) => (e.ended ? (e.endReason === 'time' ? 'finished' : e.endReason === 'left' ? 'left the game' : 'ended early') : 'running');
        const body = rows.length
          ? rows
              .map((e) => `> <t:${unix(e.startedAt)}:d> **${safe(e.player.name, 40)}** · ${safe(e.type, 40)} · ${fmtDur((e.ended ? e.endedAt : Date.now()) - e.startedAt)} · ${status(e)}`)
              .join('\n')
          : '*No roleplays found in the last 7 days.*';
        const card = shell(cfg.color, '')
          .addTextDisplayComponents(text(`## Roleplay History${q ? ` · ${safe(q, 30)}` : ''}\n-# Last 7 days, newest first\n\n${body}`))
          .addSeparatorComponents(divider())
          .addTextDisplayComponents(footerLine(Date.now()));
        return i.reply({ components: [card], flags: V2 | EPHEMERAL, allowedMentions: { parse: [] } });
      }
    } catch (err) {
      console.error('[rplog]', err);
      const payload = { content: 'Something went wrong. Check the bot console.', flags: EPHEMERAL };
      if (i.deferred || i.replied) i.editReply(payload).catch(() => {});
      else if (i.isRepliable()) i.reply(payload).catch(() => {});
    }
  });

  /* ---------------- timer + leave check (every 15 seconds) ---------------- */

  let ticking = false;
  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      const active = list().filter((e) => !e.ended);
      if (active.length) {
        let players = null; // null = could not check, so nobody is marked as left
        try {
          players = (await getFull(10_000)).players;
        } catch (err) {
          if (err.status === 422 || err.code === 3002) players = []; // server empty / offline
        }
        for (const e of active) {
          if (players) {
            const here = players.some((p) => samePlayer(p, e.player));
            e.misses = here ? 0 : (e.misses || 0) + 1;
            if (e.misses >= 2) {
              await finish(e, 'left'); // missing twice in a row = left the game
              continue;
            }
          }
          if (Date.now() >= e.endsAt) await finish(e, 'time');
        }
      }
      // forget ended RPs after 7 days
      const before = list().length;
      state.rplogs = list().filter((e) => !e.ended || Date.now() - e.endedAt < 7 * 86_400_000);
      if (state.rplogs.length !== before) save();
    } catch (err) {
      console.error('[rplog tick]', err.message);
    } finally {
      ticking = false;
    }
  }

  /* ---------------- backup: ":log rplog ..." from the command logs ---------------- */

  onErlcCommands = (cmds) => {
    for (const e of cmds) {
      if (/^:log\s+;?\s*(rplog|rpend)\b/i.test(e.command.trim())) {
        handle(e.command, e.player, 'command log').catch((err) => console.error('[rplog]', err.message));
      }
    }
  };

  /* ---------------- ER:LC Event Webhook (";" messages) ---------------- */

  // PRC's public key from https://apidocs.erlc.gg/event-webhooks (can be replaced with ERLC_WEBHOOK_PUBLIC_KEY)
  let prcKey = null;
  try {
    prcKey = crypto.createPublicKey({
      key: Buffer.from(env('ERLC_WEBHOOK_PUBLIC_KEY') || 'MCowBQYDK2VwAyEAjSICb9pp0kHizGQtdG8ySWsDChfGqi+gyFCttigBNOA=', 'base64'),
      format: 'der',
      type: 'spki',
    });
  } catch (err) {
    console.error(`[rplog] bad ER:LC webhook public key: ${err.message}`);
  }

  // The payload layout is not documented, so look for any text starting with ";" and the player near it.
  function findMessages(node, parents = [], out = [], depth = 0) {
    if (!node || typeof node !== 'object' || depth > 6) return out;
    if (Array.isArray(node)) {
      for (const n of node) findMessages(n, parents, out, depth + 1);
      return out;
    }
    const hit = Object.values(node).find((v) => typeof v === 'string' && (v.trim().startsWith(';') || /^(rplog|rpend)\b/i.test(v.trim())));
    if (hit) out.push({ text: hit.trim(), chain: [node, ...parents] });
    for (const v of Object.values(node)) if (v && typeof v === 'object') findMessages(v, [node, ...parents], out, depth + 1);
    return out;
  }

  function playerFrom(obj) {
    const nameRe = /^[A-Za-z0-9_]{3,20}$/;
    for (const [k, v] of Object.entries(obj)) {
      if (!/player|origin|sender|author|speaker|user|caller|executor|source/i.test(k)) continue;
      if (typeof v === 'string' && /^[A-Za-z0-9_]{3,20}:\d+$/.test(v)) return parsePl(v);
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const n = v.Name ?? v.Username ?? v.name ?? v.username ?? v.PlayerName;
        const id = v.UserId ?? v.Id ?? v.userId ?? v.id ?? v.PlayerId;
        if (n || id) return { name: n ? String(n) : null, id: Number(id) || null };
      }
    }
    const pair = Object.values(obj).find((v) => typeof v === 'string' && /^[A-Za-z0-9_]{3,20}:\d{3,}$/.test(v));
    if (pair) return parsePl(pair);
    const n = Object.entries(obj).find(([k, v]) => /^(player|origin|sender|author|user)?_?(name|username)$/i.test(k) && typeof v === 'string' && nameRe.test(v));
    const id = Object.entries(obj).find(([k, v]) => /^(player|origin|sender|author|user)_?id$|^userid$/i.test(k) && Number(v));
    const loose = Object.entries(obj).find(([k, v]) => /player|origin|sender|author|speaker|user/i.test(k) && typeof v === 'string' && nameRe.test(v));
    const name = n?.[1] || loose?.[1] || null;
    if (name || id) return { name, id: id ? Number(id[1]) : null };
    return null;
  }

  const seenSigs = [];
  let payloadsLogged = 0;

  const server = http.createServer((req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end('LASRP Management is running. The ER:LC Event Webhook endpoint is working.');
    }
    console.log(`[rplog] webhook request on ${clean(req.url, 60)}`);
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 65_536) req.destroy();
      else chunks.push(c);
    });
    req.on('error', () => {});
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const sig = String(req.headers['x-signature-ed25519'] || '');
      const ts = String(req.headers['x-signature-timestamp'] || '');
      let ok = false;
      if (prcKey && /^[0-9a-f]{128}$/i.test(sig.trim()) && ts && ts.length <= 40) {
        try {
          ok = crypto.verify(null, Buffer.concat([Buffer.from(ts, 'utf8'), raw]), prcKey, Buffer.from(sig.trim(), 'hex'));
        } catch {
          ok = false;
        }
      }
      if (!ok) {
        console.warn(
          `[rplog] webhook rejected: ${sig && ts ? 'signature does not match' : 'no signature headers'} ` +
            `(signature ${sig.length} chars, timestamp "${clean(ts, 40)}", body ${raw.length} bytes, headers: ${Object.keys(req.headers).join(', ')}). Normal once when ER:LC tests the URL.`,
        );
        res.writeHead(401, { 'Content-Type': 'text/plain' });
        return res.end('invalid signature');
      }
      const tsNum = Number(ts);
      const tsSec = Number.isFinite(tsNum) ? (tsNum > 1e11 ? tsNum / 1000 : tsNum) : Date.parse(ts) / 1000;
      if (Number.isFinite(tsSec) && Math.abs(Date.now() / 1000 - tsSec) > 900) {
        console.warn('[rplog] webhook ignored: timestamp too old');
        res.writeHead(401, { 'Content-Type': 'text/plain' });
        return res.end('stale timestamp');
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');

      if (seenSigs.includes(sig)) return; // same event sent twice
      seenSigs.push(sig);
      if (seenSigs.length > 300) seenSigs.splice(0, 100);

      let body;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        return;
      }
      const found = findMessages(body);
      const isRp = (t) => /^;?\s*(rplog|rpend)\b/i.test(t);
      if (payloadsLogged < 10 || found.some((f) => isRp(f.text))) {
        payloadsLogged++;
        console.log(`[rplog] webhook received: ${raw.toString('utf8').slice(0, 800)}`);
      }
      if (!found.some((f) => isRp(f.text)) && /rplog|rpend/i.test(raw.toString('utf8'))) {
        console.warn('[rplog] webhook mentions rplog but the message field was not recognised. Send this log line to whoever set up the bot.');
      }
      for (const f of found) {
        if (!isRp(f.text)) continue;
        let issuer = null;
        for (const o of f.chain) if ((issuer = playerFrom(o))) break;
        handle(f.text, issuer, 'webhook').catch((err) => console.error('[rplog]', err.message));
      }
    });
  });
  server.on('error', (err) => console.error(`[rplog] web server could not start on port ${port}: ${err.message}`));
  server.listen(port, () => console.log(`[rplog] listening for the ER:LC Event Webhook on port ${port} (any path, e.g. /erlc/events)`));

  client.once('clientReady', () => {
    tick();
    setInterval(tick, 15_000);
  });
  console.log(`[rplog] ;rplog loaded · channel=${channelId || 'NOT SET (RPLOG_CHANNEL_ID)'} · staff only=${staffOnly} · max=${maxMinutes}m`);
}

/* ================================================================== */
/* START                                                            */
/* ================================================================== */

// Moderation + quarantine (!systemq, /warn, /kick, /ban ...) - see the MODERATION section below
setupModeration({
  client,
  state,
  save,
  cfg,
  commands,
  shell,
  text,
  divider,
  fieldBlock,
  footerLine,
  avatarSection,
  oneLine,
  unix,
  fmtDur,
  clean,
  isMgmt,
  V2,
  EPHEMERAL,
});

// Server event logging - see the EVENT LOG section below
const extraCtx = {
  client,
  state,
  save,
  cfg,
  shell,
  text,
  divider,
  fieldBlock,
  footerLine,
  oneLine,
  unix,
  clean,
  isMgmt,
  V2,
  EPHEMERAL,
};
try {
  setupEventLog(extraCtx);
} catch (err) {
  console.error(`[eventlog] could not start: ${err.message}`);
}

// Info embeds (!sendcoc ...) - see the INFO EMBEDS section above
setupEmbeds(extraCtx);

// Welcome message, join roles and the verification panel (!sendverify) - see the WELCOME section above
setupWelcome(extraCtx);

// Currency, counting, blackjack, rock paper scissors - see the GAMES section above
setupGames(extraCtx);

// ER:LC automation dashboard (/erlc-dashboard) - see the ER:LC AUTOMATION section above
setupErlcAuto(extraCtx);

// /dm - see the DIRECT MESSAGES section above
setupDm(extraCtx);

// /giveaway - see the GIVEAWAYS section above
setupGiveaways(extraCtx);

// /invites, /invites-leaderboard - see the INVITE TRACKER section above
setupInvites(extraCtx);

// ;rplog in-game roleplay logs - see the ROLEPLAY LOG section above
setupRpLog(extraCtx);

client.login(cfg.token).catch((err) => {
  console.error(`\nLogin failed: ${err.message}`);
  if (/disallowed intents/i.test(err.message)) {
    console.error('Fix: Developer Portal -> Bot -> turn ON both "Server Members Intent" and "Message Content Intent", then restart.');
  } else if (/token/i.test(err.message)) {
    console.error('Fix: check DISCORD_TOKEN in .env (reset the token in the Developer Portal and paste the new one).');
  }
  process.exit(1);
});
