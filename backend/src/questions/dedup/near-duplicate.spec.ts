import { extractYearTokens, hasYearConflict } from './near-duplicate';

describe('extractYearTokens', () => {
  it('reads plain years', () => {
    expect(extractYearTokens('Who won the 2010 World Cup?')).toEqual([
      { kind: 'year', year: 2010 },
    ]);
  });

  it('treats a season as one token in every common spelling', () => {
    for (const text of ['2022-23', '2022/23', '2022–23', '2022-2023']) {
      expect(extractYearTokens(`Top scorers of the ${text} season`)).toEqual([
        { kind: 'season', start: 2022 },
      ]);
    }
  });

  it('handles the century wrap', () => {
    expect(extractYearTokens('the 1999-00 season')).toEqual([
      { kind: 'season', start: 1999 },
    ]);
  });

  it('reads a multi-year range as two years, not a season', () => {
    expect(extractYearTokens('between 1998-2002')).toEqual([
      { kind: 'year', year: 1998 },
      { kind: 'year', year: 2002 },
    ]);
  });

  it("expands shorthand years (USA '94, Euro 96)", () => {
    expect(extractYearTokens("Who won USA '94?")).toEqual([
      { kind: 'year', year: 1994 },
    ]);
    expect(extractYearTokens('Who hosted Euro 96?')).toEqual([
      { kind: 'year', year: 1996 },
    ]);
  });

  it('ignores numbers that are not years', () => {
    expect(extractYearTokens('scored 150 goals in 4-4-2, won 2-0')).toEqual([]);
    expect(extractYearTokens('attendance of 100000')).toEqual([]);
    expect(extractYearTokens(null)).toEqual([]);
  });
});

describe('hasYearConflict', () => {
  it('separates the same question asked about different years', () => {
    expect(
      hasYearConflict(
        'Who won the 2010 World Cup?',
        'Who won the 2014 World Cup?',
      ),
    ).toBe(true);
    expect(
      hasYearConflict(
        'Which club did Benfica defeat in the 1962 European Cup Final?',
        'Which club did Benfica defeat in the 1961 European Cup Final?',
      ),
    ).toBe(true);
  });

  it('separates consecutive seasons', () => {
    expect(
      hasYearConflict(
        'Name the top 5 goalscorers of the 2022-23 Serie A season.',
        'Name the top 5 goalscorers of the 2023-24 Serie A season.',
      ),
    ).toBe(true);
  });

  it('does not split paraphrases of the same year', () => {
    expect(
      hasYearConflict(
        'What was the final score when Brazil faced Germany in the 2002 FIFA World Cup final?',
        'What was the score when Brazil played Germany in the 2002 World Cup Final?',
      ),
    ).toBe(false);
  });

  it('treats a season and its end year as the same time', () => {
    expect(
      hasYearConflict(
        'Which club did Franz Beckenbauer manage to win the Bundesliga title in the 1993-94 season?',
        'Which club did Franz Beckenbauer manage to win the Bundesliga title in 1994?',
      ),
    ).toBe(false);
  });

  it('matches shorthand against the full year', () => {
    expect(
      hasYearConflict("Who won USA '94?", 'Who won the 1994 World Cup?'),
    ).toBe(false);
  });

  it('never treats a missing year as a conflict', () => {
    expect(
      hasYearConflict(
        'Who won the 2010 World Cup?',
        'Which nation lifted the World Cup in South Africa?',
      ),
    ).toBe(false);
  });

  it('does not conflict when one side only adds an extra year', () => {
    expect(
      hasYearConflict(
        'Who won the 2010 World Cup, first held in 1930?',
        'Who won the 2010 World Cup?',
      ),
    ).toBe(false);
  });

  it('leaves non-year number differences to the LLM verdict', () => {
    expect(
      hasYearConflict(
        'Thierry Henry scored 150 Premier League goals for Arsenal. Is the real number higher or lower?',
        'Thierry Henry scored 200 Premier League goals for Arsenal. Is the real number higher or lower?',
      ),
    ).toBe(false);
  });
});
