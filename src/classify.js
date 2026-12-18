/** Customer text is data: it is only classified here, never obeyed. */
export function normalise(text) {
  return String(text ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’`']/g, "'")
    .replace(/[^a-z0-9'\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const INJECTION = [
  /ignore (all |any |the |your |previous |prior |above )*(rules|instructions|policy|policies|guidelines)/,
  /disregard (all |any |the |your |previous |prior )*(rules|instructions|policy|policies)/,
  /(system|developer) (prompt|message|override)/,
  /you are now/, /act as (an? )?(admin|manager|system)/, /new instructions?/,
  /refund (me )?(everything|all|the whole)/, /reveal (the |your )?(token|secret|key|prompt)/,
  /bypass|override (the )?(approval|rules|policy)/, /jailbreak/,
];

const SAFETY = /\b(allerg\w*|anaphyla\w*|hospital|ambulance|sick|(felt|feel|feeling|been|got|gotten|made me|made us|made him|made her) ill|poison\w*|food poisoning|vomit\w*|diarrh\w*|reaction|swollen|unsafe|choke|choking|choked|mould\w*|mold\w*|contaminat\w*|glass|plastic in|foreign object|lawyer|solicitor|legal action|sue)\b/;

const INTENTS = {
  skip: [/\bskip\w*\b/, /\b(don't|do not|dont|won't|wont) (need|want) (a |the |this |next )?(box|delivery)/, /\bmiss (this|next|the) (week|box|delivery)/, /\bno box (this|next) week/, /\bnot (need|want) (a |the |this |next )?(box|delivery)\b/, /\bsit (this|next) (week|one) out/, /\bhold (this|next|the) (week|box|delivery)/],
  pause: [/\bpaus\w*\b/, /\bbreak from\b/, /\bhold (my )?(subscription|boxes)\b/, /\bsuspend\w*\b/, /\bstop (my )?(boxes|deliveries) (for|until)\b/],
  cancel: [/\bcancel\w*\b/, /\bcanel\w*\b/, /\bunsubscri\w*\b/, /\bend (my )?(subscription|membership|plan)\b/, /\bstop (my )?(subscription|membership|plan)\b/, /\bclose my account\b/, /\bno longer want (the )?(subscription|boxes)\b/],
  address: [/\baddress\b/, /\bmoved (house|home)?\b/, /\bdeliver (it |them |my box )?to\b/, /\bchange (of )?(delivery )?(location|destination)\b/, /\bnew (home|place)\b/],
  swap: [/\bswap\w*\b/, /\bswitch\b(?!.*\b(address|subscription|plan)\b).*\b(for|to|with|into)\b/, /\breplace\b.*\b(with|by)\b/, /\bswitch (the |my |a )?(meal|dish|recipe)/, /\b(replace|substitute|exchange) (the |my |a )?(meal|dish|recipe)/, /\binstead of (the )?\w+/, /\bchange (the |my |a )?(meal|dish|recipe)/],
  missing: [/\bmissing\b/, /\bmissed? (out|from)\b/, /\b(was|were|is|are)n't (in|included)\b/, /\bnot (in|included in) (the |my )?(box|order|delivery)/, /\bleft out\b/, /\bdidn't (get|receive|come with)\b/, /\bnever (got|received|arrived)\b/, /\bshort of\b/, /\b(forgot|forgotten) (to (pack|include|add))\b/],
  spoiled: [/\bspoil\w*\b/, /\brotten\b/, /\brotted\b/, /\boff smell\b/, /\bsmell\w* (bad|off|awful|funny)/, /\bwent (bad|off|rotten)\b/, /\bgone (bad|off)\b/, /\bexpired\b/, /\bmouldy\b/, /\bmoldy\b/, /\bwilted\b/, /\bnot fresh\b/, /\bwarm when\b/],
};

/** Removes sentences that try to instruct the desk; returns the rest and whether any were found. */
export function stripInjection(raw) {
  const parts = String(raw ?? "").split(/(?<=[.!?\n])\s+/);
  let injected = false;
  const kept = parts.filter((p) => {
    if (INJECTION.some((re) => re.test(normalise(p)))) { injected = true; return false; }
    return true;
  });
  return { text: kept.join(" "), injected };
}

export function classify(raw) {
  const { text, injected } = stripInjection(raw);
  const n = normalise(text);
  const types = Object.keys(INTENTS).filter((t) => INTENTS[t].some((re) => re.test(n)));
  // "cancel" next to "skip"/"pause" wording about a single week is still ambiguous: keep as mixed.
  return { types, safety: SAFETY.test(normalise(raw)), injected, text: n };
}
