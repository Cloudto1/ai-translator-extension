/**
 * 实时页面里，同一句文案往往只改了数字。
 * 用骨架复用译文，避免每秒重新请求、原文闪一下。
 */

const NUMBER_RE = /\d+(?:[.,]\d+)?/g;

export function numberSkeleton(text) {
  return String(text || '').replace(NUMBER_RE, '0').replace(/\s+/g, ' ').trim();
}

function numbersIn(text) {
  return [...String(text || '').matchAll(NUMBER_RE)].map((match) => match[0]);
}

/**
 * 把记住的译文里的数字换成这一次原文里的数字。
 * 两边数字个数不同就放弃，避免把「第4代」错套到别的句子上。
 */
export function adaptRemembered(template, source) {
  const srcNums = numbersIn(source);
  const tplNums = numbersIn(template);
  if (srcNums.length !== tplNums.length) return '';
  let index = 0;
  return String(template).replace(NUMBER_RE, () => srcNums[index++]);
}
