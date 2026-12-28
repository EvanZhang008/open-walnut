/** Words of an angry or fed-up user, English and Chinese (escaped): only counted, for the Threads benchmark. */
const FRUSTRATION_RE = new RegExp([
  // "why" asked about what an agent did; a plain "why does X work" is judged too, the judge decides.
  '\\bwhy (?:did|do|does|is|are|would|the hell|the fuck|u|you)\\b', '^\\s*why\\b',
  '\\bagain\\b', '\\bkeeps? (?:asking|doing|showing|breaking|failing|saying|making|telling|adding|getting|losing)\\b', '\\bfuck',
  'ridiculous', 'stupid', '\\bange?ry\\b', 'so angr', '\\bwtf\\b', 'what the hell', 'are you kidding', 'you are wrong', 'completely wrong', 'so dumb',
  'i told you', 'i already said', 'how many times', 'for the \\w+ time', 'not what i asked', 'makes no sense',
  'be careful', 'too much\\?', '\\?{3,}', '!{3,}',
  // Measured on 11-20's misses: his "why we need this", "so ugly", "it just doesn't".
  '\\bwhy (?:we|i|need|this|it|there|so)\\b', '\\bugly\\b', '\\bgarbage\\b', '\\bweird\\b', 'not working', 'doesn\'t work', 'just doesn\'?t',
  '\\u96be\\u770b', // nan kan (ugly)
  'freaking',
  '\\u4e3a\\u5565', // wei sha (why)
  '\\u4e0d\\u80fd\\u8fd9\\u6837', // bu neng zhe yang (it cannot be like this)
  '\\u4ed6\\u5988', // ta ma
  '\\u4f60\\u6709\\u75c5', // ni you bing
  '\\u65e0\\u8bed', // wu yu
  '\\u79bb\\u8c31', // li pu
  '\\u50bb\\u903c', // sha bi
  '\\u641e\\u4ec0\\u4e48', // gao shen me
  '\\u4e0d\\u662f\\u4e0d\\u662f', // bu shi bu shi
  '\\u5b8c\\u5168\\u662f\\u9519', // wan quan shi cuo
  '\\u5b8c\\u5168\\u9519', // wan quan cuo
  '\\u6211\\u8bf4\\u8fc7', // wo shuo guo
  '\\u6211\\u8bf4\\u4e86', // wo shuo le
  '\\u8bf4\\u4e86\\u591a\\u5c11\\u904d', // shuo le duo shao bian
  '\\u4ec0\\u4e48\\u9b3c', // shen me gui
  '\\u778e', // xia (blindly)
  '\\u5c0f\\u5fc3', // xiao xin (careful)
  '\\u4e3a\\u4ec0\\u4e48', // wei shen me (why)
  // you (again), only where it complains: zen me you / wei shen me you, you shi, you lai, you chu, you kai shi
  '(?:\\u600e\\u4e48|\\u4e3a\\u4ec0\\u4e48)\\u53c8', '\\u53c8(?:\\u662f|\\u6765|\\u51fa|\\u5f00\\u59cb)',
  '\\u4e00\\u76f4', // yi zhi (all the time)
  '\\u8001\\u662f', // lao shi (always)
  '\\u603b\\u662f', // zong shi (always)
  '\\u6211\\u64cd|\\u64cd\\u4f60|\\u64cd[!\\uff01]', // wo cao, cao ni, cao! (never cao zuo, operate)
  // He was misread or not believed (2026-12-14 audit: "that is not what I mean, can you look", "can it be you did not
  // look" were never looked at): at most about 27 of his 1,172 thread messages in a week.
  // Only where it pushes back (review of the 12-14 diff: "I meant to say thanks", "what I mean is deploy tomorrow,
  // thanks", "ming ming bai bai" and "the design is plainly good" are none).
  '\\bnot what i meant\\b', '\\bi meant\\b(?!\\s+to\\b)[^.!?]{0,40}\\b(?:not|didn\'t|never)\\b', '\\bno,? i meant\\b',
  '\\u4e0d\\u662f\\u6211\\u7684\\u610f\\u601d(?!\\u5417)', // bu shi wo de yi si, never ... ma (that is not what I mean; not "isn't that what I meant?")
  '\\u4e0d\\u662f[^\\u3002]{0,8}\\u6211\\u7684\\u610f\\u601d(?!\\u5417)', // bu shi ... wo de yi si (no, no, what I mean)
  '\\u96be\\u9053(?:\\u4f60|\\u4e0d)', // nan dao ni, nan dao bu (can it be that you, can it be not)
  '\\u660e\\u660e(?!\\u767d)(?:\\u5199|\\u8bf4|\\u663e\\u793a|\\u6807)', // ming ming xie, shuo, xian shi, biao (it plainly says, shows)
  // He was not understood, or told it to look at itself (2026-12-22 audit: of nine messages in 13 minutes, "please if u
  // don't understand it, don't be like this come on" and "did u miss context?" carried no signal and were never judged).
  '(?<!\\bif )\\b(?:u|you|agent|it) (?:still |just |really )?(?:don\'?t|didn\'?t|do not|did not|never) (?:\\w+ )?(?:understand|undersatnd|udnerstand|get it)\\b',
  '(?<!\\b(?:never|not|don\'t|won\'t) )\\b(?:miss\\w*|los[et]\\w*) (?:\\w+ )?context\\b',
  '(?:^|[,.!?;]\\s*|\\b(?:this|that|please|pls|bro|man) )come on(?=\\s*(?:[,.!?]|$))', '\\bcan (?:u|you) (?:please |pls )?ref\\w{2,4}ct\\b',
  '\u4f60[^\u3002\uff0c,\uff1f?]{0,6}\u6ca1(?:\u6709)?(?:\u7406\u89e3|\u660e\u767d|\u542c\u61c2|\u770b\u61c2|\u641e\u61c2)', // ni ... mei li jie / ming bai / ting dong (you did not understand)
  '\u4f60[^\u3002\uff0c,\uff1f?]{0,4}\u4e0d\u7406\u89e3', // ni ... bu li jie (you do not understand)
  '\u8111\u5b50\u6709(?:\u95ee\u9898|\u6bdb\u75c5|\u75c5)', // nao zi you wen ti (is something wrong with your head)
  '\u4e0d\u5bf9[\uff0c, ]*\u4e0d\u5bf9', // bu dui, bu dui (no, no)
].join('|'), 'im');

export function isFrustrated(text: string): boolean { return FRUSTRATION_RE.test(text); }
