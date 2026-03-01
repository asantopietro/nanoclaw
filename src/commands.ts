export type ParsedCommand = { type: 'clear' } | { type: 'none' };

export function parseCommand(content: string): ParsedCommand {
  const body = content.trim().replace(/^@\S+\s*/, '').trim().toLowerCase();
  if (body === '/clear') return { type: 'clear' };
  return { type: 'none' };
}
