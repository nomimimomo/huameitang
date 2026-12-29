// Inline [zh-cn, en] pairs keep imports synchronous and offline. Tests check both catalogs.
const messages = {
    'hmt.mail.empty': ["未找到消息","No messages found"],
    'hmt.mail.missing': ["找不到原消息","Message unavailable"],
    'hmt.mail.floor': ["正文","Source"],
    'hmt.mail.export': ["导出 Markdown","Export Markdown"],
    'hmt.mail.unpin': ["取消置顶","Unpin"],
    'hmt.mail.pin': ["置顶","Pin"],
    'hmt.mail.menu': ["会话菜单","Conversation menu"],
    'hmt.mail.search': ["搜索消息","Search messages"],
    'hmt.settings.shortcut': ["快捷键 Alt+Shift+P","Shortcut Alt+Shift+P"],
    'hmt.settings.duck': ["角色朗读时压低音乐","Lower music during narration"],
    'hmt.nav.home': ["此刻","Now"],
    'hmt.nav.music': ["一起听","Listen together"],
    'hmt.nav.create': ["创作","Create"],
    'hmt.nav.settings': ["设置","Settings"],
    'hmt.nav.manage': ["管理","Manage"],
    'hmt.nav.conversation': ["消息","Messages"],
    'hmt.nav.role': ["聊角色","Character chat"],
    'hmt.nav.back': ["返回","Back"],
    'hmt.nav.full': ["全屏","Full screen"],
    'hmt.nav.half': ["半屏","Half screen"],
    'hmt.nav.close': ["收起","Collapse"],
    'hmt.watch.play': ["播放","Play"],
    'hmt.watch.pause': ["暂停","Pause"],
    'hmt.watch.resume': ["点击继续播放","Tap to resume playback"],
    'hmt.watch.idle': ["暂无播放","Nothing playing"],
    'hmt.watch.unread': ["${0}条未读","Unread messages: ${0}"],
    'hmt.watch.playFailed': ["播放失败，请重新选歌","Playback failed. Choose another track."],
    'hmt.message.send': ["发送","Send"],
    'hmt.message.sending': ["发送中…","Sending…"],
    'hmt.message.empty': ["暂无消息","No messages yet"],
    'hmt.message.placeholder': ["输入消息…","Write a message…"],
    'hmt.message.count': ["${0} 条","Messages: ${0}"],
    'hmt.message.from': ["${0}发来${1}条消息","New messages from ${0}: ${1}"],
    'hmt.message.stop': ["停止生成","Stop generating"],
    'hmt.settings.refresh': ["刷新连接","Refresh connections"],
    'hmt.settings.profile': ["选择连接配置","Select a connection profile"],
    'hmt.settings.mail': ["角色主动来信","Proactive letters from characters"],
    'hmt.settings.interval': ["间隔楼层","Messages between letters"],
    'hmt.settings.yield': ["检测到其他小手机/前端块时自动退让","Yield to other phone extensions or embedded interfaces"],
    'hmt.settings.demo': ["本地示例","Local demo"],
    'hmt.settings.exitDemo': ["退出示例","Exit demo"],
    'hmt.backup.save': ["备份到酒馆服务端","Back up to the SillyTavern server"],
    'hmt.backup.restore': ["从服务端恢复","Restore from server"],
    'hmt.backup.saving': ["正在备份…","Backing up…"],
    'hmt.backup.restoring': ["正在恢复…","Restoring…"],
    'hmt.backup.empty': ["本地无信件，未上传","No local letters to upload."],
    'hmt.backup.missing': ["未找到备份","No backup found."],
    'hmt.backup.saved': ["已备份 · ${0} 封","Letters backed up: ${0}"],
    'hmt.backup.restored': ["已合并恢复 · ${0} 封","Letters after merging: ${0}"],
    'hmt.backup.available': ["服务端有 ${0} 封信，点击合并恢复","Letters on server: ${0}. Tap to merge and restore."],
    'hmt.wordCount.title': ["动态字数","Dynamic word count"],
    'hmt.wordCount.multiplier': ["字数倍率","Word count multiplier"],
    'hmt.wordCount.minimum': ["空输入下限","Minimum for empty input"],
    'hmt.wordCount.target': ["目标字数：${0}","Target word count: ${0}"],
    'hmt.regex.title': ["正则预览","Regex preview"],
    'hmt.regex.global': ["全局","Global"],
    'hmt.regex.character': ["角色","Character"],
    'hmt.regex.preset': ["预设","Preset"],
    'hmt.regex.disabled': ["已禁用","Disabled"],
    'hmt.regex.empty': ["暂无正则脚本","No regex scripts found"],
    'hmt.risk.backup': ["含信件正文与收发信息。多设备请依次操作，同时备份可能互相覆盖。","Backups include letter contents and sender and recipient details. Back up one device at a time to avoid overwrites."],
    'hmt.risk.connection': ["手机使用聊角色连接，发送角色简介、近期正文与手机记录。删除配置后需重新选择。","The phone sends character details, recent chat text and phone history through the character chat connection. Select a new profile if the previous one was deleted."],
    'hmt.risk.regex': ["仅供预览，请先核对脚本来源。","Preview only. Check the script source first."],
    'hmt.error.retry': ["重试","Retry"],
    'hmt.error.reselect': ["连接配置已删除，请重新选择。","This connection profile was deleted. Select another one."],
    'hmt.error.backup': ["操作未完成，请检查敏感内容、网络或版本冲突后重试","Operation failed. Check for sensitive content, network issues or version conflicts and try again."],
    'hmt.error.mailbox': ["无法检查信箱，请检查连接后重试。","Cannot check the mailbox. Check your connection and retry."],
    'hmt.error.cancel': ["取消","Cancel"],
    'hmt.settings.noProfile': ["请在连接管理器启用并保存配置","Enable and save a profile in Connection Manager"],
    'hmt.message.stopped': ["已停止生成","Generation stopped"],
    'hmt.message.readonly': ["只读","Read only"],
    'hmt.message.seconds': ["秒","s"],
    'hmt.settings.talk': ["聊角色与手机来信","Character chat and letters"],
    'hmt.settings.au': ["AU 创作","AU creation"],
    'hmt.risk.switch': ["切换将停止播放、清空未保存的页面内容和本次讨论。","Switching stops playback and clears unsaved content and this discussion. "],
    'hmt.risk.exit': ["退出本地示例，回到正式功能？","Exit the local demo?"],
    'hmt.risk.enter': ["进入本地双角色示例？仅有合成音乐和固定讨论，不连接账号或模型。","Open the two-character demo? It uses synthetic audio and scripted replies, without an account or model."],
    'hmt.error.switch': ["模式切换失败，请检查扩展文件和宿主状态后重试。","Switch failed. Check extension files and host status."],
    'hmt.error.version': ["设置版本不兼容，手机消息仅保留在内存中","Incompatible settings. Messages are kept in memory only."],
    'hmt.demo.reply': ["查看固定回答","Show scripted reply"],
    'hmt.demo.only': ["示例仅提供听歌与讨论","The demo supports only music and discussion."],
};

/** Pass the host context or null. Re-read the locale on each call for live switches. */
export function translate(ctx, key, ...values) {
    if (!Object.hasOwn(messages, key)) return key;
    let english = false;
    try {
        english = /^en(?:[-_]|$)/i.test(ctx?.getCurrentLocale?.());
    } catch { /* Default to Chinese when the host is unavailable. */ }

    const fallback = messages[key][english ? 1 : 0];
    let text = fallback;
    try {
        const result = ctx?.translate?.(fallback, key);
        if (typeof result === 'string' && result.trim() && result !== key) text = result;
    } catch { /* Keep local text when the host is not ready. */ }

    return text.replace(/\$\{(\d+)\}/g, (token, index) => String(values[index] ?? token));
}
