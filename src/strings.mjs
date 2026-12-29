/**
 * [INPUT]: Bottega's UI locale.
 * [OUTPUT]: English and Chinese strings for reading history.
 * [POS]: Local replacement for Rewind's browser extension messages.
 * [PROTOCOL]: Update this header when making changes.
 */

const messages = {
  history: ["Recently seen", "最近看过"],
  search: ["Search", "搜索"],
  images: ["Images", "图片"],
  videos: ["Videos", "视频"],
  image: ["Image", "图片"],
  video: ["Video", "视频"],
  card: ["Link preview", "链接预览"],
  options: ["Time filters and history settings", "时间筛选和阅读记录设置"],
  filters: ["Filter history", "筛选阅读记录"],
  all: ["All", "全部"],
  today: ["Today", "今天"],
  yesterday: ["Yesterday", "昨天"],
  recent: ["Posted ≤2h", "近 2 小时发布"],
  recentHint: ["Posted in the last 2 hours", "仅显示最近两小时发布的帖子"],
  quotes: ["Quotes", "引用"],
  reposts: ["Reposts", "转帖"],
  noMatch: ["No matching posts", "没有匹配的帖子"],
  showAll: ["Show all posts", "查看全部帖子"],
  empty: ["No posts yet", "还没有阅读记录"],
  browse: [
    "Enable recording in the toolbar to save posts you see on X Home.",
    "在顶部开启记录，保存你在 X 首页看过的帖子。",
  ],
  closeToRecord: [
    "Close this panel and browse X Home to record posts.",
    "收起面板后，在 X 首页浏览的帖子会显示在这里。",
  ],
  paused: ["History is paused", "已暂停保存阅读记录"],
  resume: ["Resume saving", "继续保存"],
  more: ["Show more", "显示更多"],
  partial: ["Partial", "部分内容"],
  views: ["{n} views", "看过 {n} 次"],
  post: ["View original post", "查看原帖"],
  seen: ["Viewed {time}", "浏览于 {time}"],
  copy: ["Copy post and link", "复制帖子和链接"],
  copied: ["Copied", "已复制"],
  copyFailed: ["Could not copy this post.", "无法复制这条帖子。"],
  openFailed: ["Could not open this post.", "无法打开原帖。"],
  remove: ["Remove from history", "从记录中移除"],
  removeTitle: ["Remove this post from history?", "从阅读记录中移除这条帖子？"],
  delete: ["Remove", "移除"],
  settings: ["History settings", "阅读记录设置"],
  close: ["Close", "关闭"],
  cancel: ["Cancel", "取消"],
  keepDays: ["Keep for (days)", "保留天数"],
  maxPosts: ["Maximum posts", "最多保留帖子数"],
  forever: ["Forever", "永久"],
  unlimited: ["No limit", "不限"],
  zone: ["Time zone · {zone}", "时区 · {zone}"],
  preview: ["Preview changes", "预览变更"],
  apply: ["Apply changes", "确认应用"],
  impact: [
    "This will remove {posts} posts and {views} views.",
    "将移除 {posts} 条帖子和 {views} 条浏览记录。",
  ],
  applied: ["History settings updated", "已更新阅读记录设置"],
  stale: ["History changed. Preview the changes again.", "阅读记录已变化，请重新预览。"],
  clear: ["Clear history", "清空阅读记录"],
  clearTitle: ["Clear all history?", "清空全部阅读记录？"],
  clearBody: [
    "This permanently deletes your saved posts and pauses saving.",
    "保存的帖子将被永久删除，清空后会暂停保存。",
  ],
  loadFailed: ["Could not load reading history.", "无法加载阅读记录。"],
  saveFailed: ["Could not save the changes.", "无法保存更改。"],
  retry: ["Try again", "重试"],
};

export function translator(locale) {
  const index = /^zh\b/i.test(locale) ? 1 : 0;
  return (key, values) => messages[key][index].replace(/\{(\w+)\}/g, (_, name) => values[name]);
}
