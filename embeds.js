/**
 * Los Angeles State Roleplay (LASRP) - Info embeds
 *
 * Prefix commands that post a fixed info card (same Components V2 look as the session panel):
 *   !sendcoc            -> posts the Chain of Command in this channel
 *   !sendcoc #channel   -> posts it in another channel
 *   !senddepembed       -> posts the Departments card (banner: DEPARTMENT_BANNER_URL in .env)
 *
 * Who can use it: management (MGMT_ROLE_IDS) or anyone with Administrator.
 * The command message is deleted after the card is posted.
 *
 * To add another embed: add a new entry to EMBEDS below (the key is the command name without the prefix).
 *
 * Loaded from index.js with:  require('./embeds')(extraCtx);
 */
const {
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
} = require('discord.js');

module.exports = function setupEmbeds(ctx) {
  const { client, cfg, isMgmt } = ctx;

  const prefix = String(process.env.COMMAND_PREFIX ?? '!').trim() || '!';
  const V2 = MessageFlags.IsComponentsV2;

  /* ---------------- building blocks ---------------- */

  const text = (c) => new TextDisplayBuilder().setContent(c);
  const divider = (big = false) =>
    new SeparatorBuilder()
      .setDivider(true)
      .setSpacing(big ? SeparatorSpacingSize.Large : SeparatorSpacingSize.Small);
  const gallery = (url) => new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(url));

  // Banner on top, the text blocks, footer strip at the bottom (same layout as the session panel)
  function card(blocks, { color = cfg.color, banner = cfg.bannerUrl, footer = cfg.footerUrl } = {}) {
    const c = new ContainerBuilder().setAccentColor(color);
    if (banner) c.addMediaGalleryComponents(gallery(banner)).addSeparatorComponents(divider());
    for (const b of Array.isArray(blocks) ? blocks : [blocks]) c.addTextDisplayComponents(text(b));
    if (footer) c.addSeparatorComponents(divider()).addMediaGalleryComponents(gallery(footer));
    return [c];
  }

  /* ---------------- the embeds ---------------- */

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

  /* ---------------- command handler ---------------- */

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
        // parse: [] -> the role / user mentions show as names but nobody gets pinged
        await target.send({ components: build(), flags: V2, allowedMentions: { parse: [] } });
      } catch (err) {
        console.error(`[embeds:${cmd}]`, err.message);
        return say('I could not post that. Check my permissions in the channel (and that the image links still work).');
      }

      // remove the "!sendcoc" message; tell the event log not to log this delete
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
};
