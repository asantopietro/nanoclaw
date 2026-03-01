import { describe, it, expect } from 'vitest';

import { parseCommand } from './commands.js';

describe('parseCommand', () => {
  it('recognizes /clear standalone', () => {
    expect(parseCommand('/clear')).toEqual({ type: 'clear' });
  });

  it('recognizes /clear with trigger prefix', () => {
    expect(parseCommand('@Hal /clear')).toEqual({ type: 'clear' });
  });

  it('is case insensitive', () => {
    expect(parseCommand('/CLEAR')).toEqual({ type: 'clear' });
    expect(parseCommand('/Clear')).toEqual({ type: 'clear' });
    expect(parseCommand('@Hal /CLEAR')).toEqual({ type: 'clear' });
  });

  it('handles leading/trailing whitespace', () => {
    expect(parseCommand('  /clear  ')).toEqual({ type: 'clear' });
    expect(parseCommand('  @Hal  /clear  ')).toEqual({ type: 'clear' });
  });

  it('does not match /clearance (partial prefix)', () => {
    expect(parseCommand('/clearance')).toEqual({ type: 'none' });
  });

  it('returns none for empty string', () => {
    expect(parseCommand('')).toEqual({ type: 'none' });
  });

  it('returns none for regular messages', () => {
    expect(parseCommand('hello world')).toEqual({ type: 'none' });
    expect(parseCommand('@Hal what is the weather')).toEqual({ type: 'none' });
  });
});
