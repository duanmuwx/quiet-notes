// Test whole graphemes: ZWJ/variation selectors attached to emoji or a base
// letter stay with that visible content. Offsets and original text stay intact.
const separator = /^(?:\s|\p{Default_Ignorable_Code_Point})+$/u;
export function isPageSeparator(grapheme: string): boolean { return separator.test(grapheme); }
export function hasPageContent(text: string): boolean { return text.length > 0 && !separator.test(text); }
