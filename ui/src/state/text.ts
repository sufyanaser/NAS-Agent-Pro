// Terminal colour sequences (for example from a Playwright error) mean nothing in a window; remove them for display only.
// Built at run time because a literal escape character in a regular expression is rejected by the lint rules.
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, 'g');

export const stripAnsi = (text: string): string => text.replace(ANSI, '');
