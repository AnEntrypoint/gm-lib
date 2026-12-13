export const VERDICTS = ['refuted', 'holds'];

export const verifyClaim = async ({ claim, checkers = 3, refuteAt = 2, minValid = 2, check }) => {
  const votes = [];
  for (let index = 0; index < checkers; index++) {
    try {
      const verdict = await check({ claim, index });
      if (VERDICTS.includes(verdict)) votes.push(verdict);
    } catch {
      votes.push(null);
    }
  }
  const valid = votes.filter((vote) => vote !== null);
  const refuted = valid.filter((vote) => vote === 'refuted').length;
  const status = refuted >= refuteAt ? 'refuted' : valid.length < minValid ? 'unverified' : 'verified';
  return { claim, status, votes: { valid: valid.length, refuted, holds: valid.length - refuted } };
};
