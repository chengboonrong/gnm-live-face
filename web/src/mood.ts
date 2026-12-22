export const MOODS = ['neutral', 'curious', 'amused', 'delighted', 'surprised', 'thoughtful', 'tender', 'sad', 'wry'] as const;
export type Mood = (typeof MOODS)[number];
export interface Feeling { mood: Mood; intensity: number }

// What words give away, strong cues first. Every cue in a clause adds up and the strongest mood wins.
// ponytail: word spotting, English only. A small model would read irony better.
const CUES: [Mood, number, RegExp][] = [
  ['surprised', 2, /\b(o+h+|wh?oa|wow|goodness|gosh|gasp\w*|surpris\w*|astonish\w*|amaz\w*|sudden\w*|startl\w*|unbelievabl\w*|incredibl\w*)\b/gi],
  ['amused', 2, /\b((ha)+h?|heh\w*|funny|funni\w*|laugh\w*|giggl\w*|chuckl\w*|jok(e|es|ing)|silly|tickl\w*|grin\w*|ridiculous\w*|mischie\w*|absurd\w*|hilarious)\b/gi],
  ['amused', 1.2, /\b(wobbl\w*|squeak\w*|lump\w*|wiggl\w*|sneez\w*|hats?|toes?|ears?|noses?|fl(y|ies)|bugs?|pigeons?|ducks?|puddings?|clums\w*|trip(ped|ping)|bonk\w*|smil\w*)\b/gi],
  ['delighted', 2, /\b(love(ly|d|s)?|wonderful\w*|delight\w*|happ(y|ily|iness)|joy\w*|marvel\w*|fantastic|splendid\w*|hooray|yay|hello|hi|welcome|thanks?|thank you|excit\w*)\b/gi],
  ['delighted', 1.2, /!|\b(beautiful\w*|grand|great|glad|brilliant\w*|charming|cozy|cosy|danc\w*|sing\w*|sparkl\w*|bright\w*|colou?rful|yes|perfect\w*|fun|favou?rite|best|sweet|magic\w*)\b/gi],
  ['tender', 2, /\b(gentl\w*|tender\w*|kind(ness|ly)?(?! of)|comfort\w*|cared?|dear|friends?|lov(e|ing) you)\b/gi],
  ['tender', 1.2, /\b(soft\w*|warm\w*|quiet\w*|remember\w*|home|hearts?|hands?|held|hold(ing)?|together|shared?|listen\w*)\b/gi],
  ['sad', 2, /\b(sad\w*|lonel\w*|alone|sorry|sigh\w*|cry(ing)?|tears?|goodbye|farewell|miss(ed|ing)|lost|hurts?)\b/gi],
  ['sad', 1.2, /\b(fad(e|es|ed|ing)|forg(e|o)t\w*|fragile|crack(s|ed)?|broken|stillness|no longer|((ca|wo)n't|cannot) (see|move|stay|join|feel|walk|touch))\b/gi],
  ['wry', 2, /\b(honestly|admittedly|technically|supposedly|apparently|mind you|to be fair|so to speak|not exactly|if i had any|never have to|for someone (made )?of|frankly|allegedly|or so i('m| am) told)\b/gi],
  ['wry', 1.2, /\b(rather|quite|of course|at least|though|fancy|risky|hardly|probably|dignified|important|wrinkl\w*|only just|still a bit|a little too)\b/gi],
  ['thoughtful', 2, /\b(h+m+|m+hm+|not (entirely |quite |really )?sure|let me (think|see)|hard to say|difficult to say|it depends|i'm unsure|who knows)\b/gi],
  ['thoughtful', 1.2, /…|\.\.\.|\b(perhaps|maybe|i think|i (do )?suppose|i imagine|believe|sometimes|memor(y|ies)|meaning\w*|myster\w*|in a way|from my point of view|as if|seems?|dream\w*|becom\w*)\b/gi],
  ['curious', 2, /\?|\b(wonder(s|ed|ing)?|curious\w*|what if|puzzl\w*|explor\w*|peculiar\w*)\b/gi],
  ['curious', 1.2, /\b(imagin\w*|strange\w*|odd(ly)?|whose|secrets?|what lies|looks? like|sounds? like|tastes? like|feels? like|i('d| would) like to|discover\w*|closer)\b/gi],
];

const DENIED = /\b(not|never|no|hardly|\w+n't)( \w+){0,2} $/i; // "I do not feel alone" is not sad
export const CLEAR = 0.8; // the intensity of a single strong cue

/** The feeling a clause gives away, or undefined when nothing in it does. */
export function moodOf(clause: string): Feeling | undefined {
  const text = clause.replace(/’/g, "'");
  const score = new Map<Mood, number>();
  for (const [mood, weight, cue] of CUES) {
    const found = Math.min(2, [...text.matchAll(cue)].filter(m => !DENIED.test(text.slice(0, m.index))).length) * weight;
    if (found) score.set(mood, (score.get(mood) ?? 0) + found);
  }
  let best: Feeling | undefined, top = 0;
  for (const [mood, sum] of score) if (sum > top) { top = sum; best = { mood, intensity: Math.min(1, 0.5 + 0.15 * sum) }; }
  return best;
}
