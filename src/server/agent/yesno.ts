/** Deterministic confirmation detection (English + Hinglish). A "yes" with a change request is NOT a yes. */
const YES = /^(yes|yess+|y|yeah|yea|yep|yup|sure|ok|okay|okk+|confirm|confirmed|place it|place the order|place order|go ahead|go for it|do it|order it|order now|haan|han|haa|ha|haan ji|ji haan|ji|theek hai|thik hai|theek h|kar do|kardo|karo|done|absolutely|please do|sounds good|perfect|correct|right|lets go|let's go|book it|chalo|bilkul|👍|✅)\b/i;
const NO = /^(no|nope|nah|na|cancel|stop|wait|hold on|don't|do not|dont|nahi|nahin|mat|ruko|not now|never ?mind|nevermind)\b/i;
const CHANGE = /\b(but|instead|change|make it|add|remove|swap|replace|less|more|cheaper|without|except|different|another|other|also|plus)\b/i;

const clean = (s: string) => s.trim().toLowerCase().replace(/[!.,]+$/g, '').replace(/\s+/g, ' ');

export function isAffirmative(text: string) {
  const t = clean(text);
  if (!t || NO.test(t) || CHANGE.test(t)) return false;
  if (/^(👍|✅|👌|🙏)+$/u.test(t)) return true;
  return YES.test(t) || /^(yes|haan|ok)[\s,]+(please|ji|sure|go ahead|confirm|place it)/.test(t);
}

export function isNegative(text: string) {
  const t = clean(text);
  return NO.test(t) && !/^no[,\s]+(make|add|remove|swap|change|i want|give)/.test(t);
}

export function isHinglish(text: string) {
  return /\b(haan|nahi|kuch|khana|mujhe|chahiye|kar do|kardo|teekha|tikha|jaldi|sasta|accha|acha|bhai|yaar|wala|wali|aur|bhi|ek|do\s+plate|theek)\b/i.test(text);
}
