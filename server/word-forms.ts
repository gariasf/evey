// Finds an English word or phrase in a text, in any of its regular forms.
const shortestInflectedLength = 3;

function regularForms(word: string): string[] {
  const stem = word.slice(0, -1);
  const forms = [word, `${word}s`, `${word}ing`];
  if (/(?:[sxzo]|ch|sh)$/i.test(word)) forms.push(`${word}es`);
  if (/[^aeiou]y$/i.test(word)) forms.push(`${stem}ies`, `${stem}ied`);
  if (/e$/i.test(word)) forms.push(`${word}d`, `${stem}ing`);
  else forms.push(`${word}ed`);
  if (/[^aeiou][aeiou][^aeiouwxy]$/i.test(word)) {
    forms.push(`${word}${word.at(-1)}ed`, `${word}${word.at(-1)}ing`);
  }
  return forms;
}

export function formsPattern(word: string) {
  const eachWord = word
    .trim()
    .split(/\s+/)
    .map((part) => (part.length < shortestInflectedLength ? [part] : regularForms(part)))
    .map((forms) => `(?:${forms.map(RegExp.escape).join("|")})`);
  return new RegExp(`(?<![\\p{L}\\p{N}])${eachWord.join("\\s+")}(?![\\p{L}\\p{N}])`, "giu");
}
