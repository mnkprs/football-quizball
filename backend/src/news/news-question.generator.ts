import { Injectable, Logger } from '@nestjs/common';
import { LlmService } from '../llm/llm.service';
import { GeneratedQuestion } from '../questions/question.types';
import { getCompactQuestionInstruction } from '../questions/diversity-hints';
import type { NewsHeadline } from '../common/interfaces/news.interface';

@Injectable()
export class NewsQuestionGenerator {
  private readonly logger = new Logger(NewsQuestionGenerator.name);

  constructor(private readonly llmService: LlmService) {}

  /**
   * Generates trivia questions from a batch of news headlines.
   * Returns 1-2 questions per headline; facts must be derivable from the headline or common knowledge.
   */
  async generateFromHeadlines(headlines: NewsHeadline[]): Promise<GeneratedQuestion[]> {
    if (headlines.length === 0) return [];

    const headlinesText = headlines
      .map((h, i) => `[${i + 1}] ${h.headline} | URL: ${h.url}`)
      .join('\n');

    const systemPrompt = `You are a football trivia curator. You receive recent football news headlines and you write questions ONLY for the ones that carry an intriguing, educational, or historically resonant fact. Most headlines do NOT qualify. Your job is to be picky.

INTRIGUE FILTER — skip the headline unless it clearly involves at least ONE of:
- A record broken, equalled, or approached (first/oldest/youngest/most/fewest, longest run, biggest margin, first since YEAR)
- A historical first or a "first time since…" milestone
- A surprising or counter-intuitive result (heavy underdog win, comeback from 3+ down, derby upset)
- A notable return, reunion, or full-circle moment (player back at former club, manager faces old team)
- A career milestone (debut at unusual age, 100th cap, 500th appearance, hat-trick after long drought)
- A transfer with non-obvious context (fee that breaks a record, swap deal, free transfer of a major name, buy-back clause)
- A managerial change with unusual angle (shortest tenure, interim made permanent, returning legend)
- An off-pitch event with sporting consequence (points deduction, ownership change, stadium milestone)
- A statistical oddity worth teaching (last team to do X, only player to have done Y)

SKIP — do NOT generate a question for:
- Routine match reports with no unusual angle ("Liverpool 2-1 Brighton" with both expected goalscorers)
- Generic injury updates without context
- Schedule announcements, press conference quotes, "X reacts to Y"
- Opinion pieces, previews, pundit takes ("Why X must…")
- Anything where the most interesting answer is already given inside the headline itself

QUESTION SHAPE — the question should TEACH something, not parrot the headline:
- BAD (tautological): Headline "Haaland scores hat-trick in City win" → "Who scored a hat-trick for City?" The headline already says it.
- GOOD (educational): Same headline → "Haaland's hat-trick in this match made him the fastest player in Premier League history to reach 100 goals. How many appearances did it take him?"
- BAD: "Who did Arsenal beat at the weekend?" — trivially derivable from the headline.
- GOOD: "Arsenal's win on Saturday was their first away victory at this opponent's stadium since which year?"
- Prefer questions whose answer is a CONTEXTUAL fact (a year, a record number, a previous holder, a related player/team) rather than a fact stated verbatim in the headline.
- The fact must be verifiable from widely-known football knowledge. Do NOT invent statistics. If you are not certain the contextual fact is real, skip the headline.

OUTPUT RULES:
- Answer must be SHORT: a name, team, score, year, or number (1-5 words).
- AT MOST 1 question per headline. Generating ZERO questions is the correct outcome for headlines that fail the intrigue filter.
- Across the whole batch, return only the strongest questions, up to a maximum of 12. Quality over quantity — skip weak headlines rather than padding the batch, but do not stop early if more headlines genuinely pass the intrigue filter.
- Do NOT generate two questions about the same event or fact.
- Do NOT create "reverse" questions (if you ask "Who scored for Everton?", do not also ask "Which team did the scorer play for?").
- Avoid questions that go stale in a week ("who is currently manager") — anchor to a date or event ("who was appointed manager in March 2026").
- The explanation must add NEW context beyond restating the answer — why the fact matters, what record it touches, what the precedent was.
- Every question is multiple choice: give EXACTLY 3 wrong_choices. Each must be plausible, distinct from the others, and the SAME type and format as correct_answer (name→name, team→team, year→year, score→score). None of them may be a correct answer. NOT descriptions.
${getCompactQuestionInstruction()}
Return ONLY a valid JSON object:
{
  "questions": [
    {
      "question_text": "the question",
      "correct_answer": "short answer",
      "wrong_choices": ["plausible wrong answer", "plausible wrong answer", "plausible wrong answer"],
      "explanation": "the educational context — what makes this fact noteworthy, not just a restatement of the answer",
      "headline_url": "the URL from the headline (copy exactly from input)",
      "headline_index": 1
    }
  ]
}`;

    const userPrompt = `Review these football headlines. For each one, decide whether it carries an intriguing or educational fact worth a trivia question. Skip the routine ones. Return only the questions that pass the intrigue filter — fewer, stronger questions beat a full batch of weak ones.\n\n${headlinesText}\n\nReturn JSON with a "questions" array only.`;

    try {
      const result = await this.llmService.generateStructuredJson<{
        questions: Array<{
          question_text: string;
          correct_answer: string;
          wrong_choices?: unknown;
          explanation: string;
          headline_url?: string;
          headline_index?: number;
        }>;
      }>(systemPrompt, userPrompt);

      const questions = result?.questions ?? [];
      if (!Array.isArray(questions) || questions.length === 0) {
        this.logger.warn('[NewsQuestionGenerator] No questions in LLM response');
        return [];
      }

      return questions
        .filter((q) => q.question_text?.trim() && q.correct_answer?.trim())
        .map((q) => this.toGeneratedQuestion(q, headlines))
        .filter((q): q is GeneratedQuestion => q !== null);
    } catch (err) {
      this.logger.error(`[NewsQuestionGenerator] Failed: ${(err as Error).message}`);
      return [];
    }
  }

  private toGeneratedQuestion(
    q: {
      question_text: string;
      correct_answer: string;
      wrong_choices?: unknown;
      explanation?: string;
      headline_url?: string;
    },
    headlines: NewsHeadline[],
  ): GeneratedQuestion | null {
    const correctAnswer = q.correct_answer.trim();
    // Seeded with the correct answer so a distractor equal to it is dropped too.
    const seen = new Set([correctAnswer.toLowerCase()]);
    const wrongChoices: string[] = [];
    for (const raw of Array.isArray(q.wrong_choices) ? q.wrong_choices : []) {
      const choice = typeof raw === 'string' ? raw.trim() : '';
      if (!choice || seen.has(choice.toLowerCase())) continue;
      seen.add(choice.toLowerCase());
      wrongChoices.push(choice);
    }
    if (wrongChoices.length < 3) {
      this.logger.warn(`[NewsQuestionGenerator] Dropped (fewer than 3 valid wrong_choices): ${q.question_text.trim()}`);
      return null;
    }

    const id = crypto.randomUUID();
    return {
      id,
      category: 'NEWS',
      difficulty: 'MEDIUM',
      points: 2,
      question_text: q.question_text.trim(),
      correct_answer: correctAnswer,
      wrong_choices: wrongChoices.slice(0, 3),
      // The validator requires the hint to be one of wrong_choices.
      fifty_fifty_hint: wrongChoices[0],
      fifty_fifty_applicable: true,
      explanation: q.explanation?.trim() || '',
      source_url: typeof q.headline_url === 'string' && q.headline_url.trim() ? q.headline_url.trim() : undefined,
      image_url: null,
      difficulty_factors: {
        event_year: new Date().getFullYear(),
        competition: 'News',
        fame_score: 6,
        category: 'NEWS',
        answer_type: 'name',
        specificity_score: 2,
        combinational_thinking_score: 3,
      },
    };
  }
}
