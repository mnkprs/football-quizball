/**
 * BoardComponent — computed signals and user-action specs.
 *
 * Covers:
 *   - categoryRows(): empty array when boardState is null
 *   - categoryRows(): returns shaped rows for a board with categories
 *   - isActivePlayer(): true for currentPlayerIndex, false otherwise
 *   - isLocalPlayer(): delegates to store.isLocalPlayer
 *   - canPickCells(): true when isLocalPlayer for current index
 *   - scoreCardClass(): 'active' for current player, '' otherwise
 *   - armDouble(): calls store.armDouble  ← double-down arming
 *   - disarmDouble(): calls store.disarmDouble
 *   - selectQuestion(): skips answered cells
 *   - selectQuestion(): calls store.selectQuestion for unanswered cells
 *
 * Strategy: stub GAME_STORE_TOKEN with signal-backed state + vi.fn() methods.
 * Do NOT render the template (NgOptimizedImage and child components need full setup).
 *
 * Test runner: Vitest (globals: true).
 */

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';

import { BoardComponent } from './board';
import { GAME_STORE_TOKEN } from '../../core/game-store.token';
import { GameStore } from '../../core/game.store';
import { LanguageService } from '../../core/language.service';

// ---------------------------------------------------------------------------
// Stubs
// ---------------------------------------------------------------------------

function makeBoard(overrides: Record<string, unknown> = {}) {
  return {
    currentPlayerIndex: 0,
    players: [
      { name: 'Alice', score: 20, lifelineUsed: false },
      { name: 'Bob', score: 10, lifelineUsed: false },
    ],
    board: [
      [
        { question_id: 'q1', points: 10, answered: false, category: 'HISTORY', answered_by: null },
        { question_id: 'q2', points: 20, answered: true, category: 'HISTORY', answered_by: 'Alice' },
      ],
      [
        { question_id: 'q3', points: 30, answered: false, category: 'PLAYER_ID', answered_by: null },
      ],
    ],
    categories: [
      { key: 'HISTORY', label: 'History' },
      { key: 'PLAYER_ID', label: 'Player ID' },
    ],
    status: 'IN_PROGRESS',
    ...overrides,
  };
}

function makeStoreMock() {
  const boardSig = signal(makeBoard());
  return {
    boardState: boardSig,
    players: signal([
      { name: 'Alice', score: 20 },
      { name: 'Bob', score: 10 },
    ]),
    currentPlayer: signal({ name: 'Alice', score: 20 }),
    phase: signal('board'),
    loading: signal(false),
    doubleArmed: signal(false),

    selectQuestion: vi.fn().mockResolvedValue(undefined),
    armDouble: vi.fn(),
    disarmDouble: vi.fn(),
    isLocalPlayer: vi.fn().mockReturnValue(true),
  };
}

function makeLanguageMock() {
  return {
    t: signal({
      catHistory: 'HISTORY',
      catPlayerId: 'PLAYER ID',
      catLogoQuiz: 'LOGO QUIZ',
      catHigherLower: 'HIGHER / LOWER',
      catGuessScore: 'GUESS THE SCORE',
      catGeography: 'GEOGRAPHY',
      catGossip: 'GOSSIP',
      catTop5: 'TOP 5',
      catNews: 'NEWS',
      turn: 'Turn',
      use2x: 'USE 2x',
      cancel2x: 'CANCEL 2x',
      armed2x: '2x ARMED',
    } as Record<string, string>),
  };
}

function buildComponent(storeMock = makeStoreMock()) {
  TestBed.configureTestingModule({
    imports: [BoardComponent],
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: GAME_STORE_TOKEN, useValue: storeMock },
      { provide: GameStore, useValue: storeMock },
      { provide: LanguageService, useValue: makeLanguageMock() },
    ],
  });

  const fixture = TestBed.createComponent(BoardComponent);
  return { fixture, component: fixture.componentInstance, storeMock };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('BoardComponent', () => {
  afterEach(() => TestBed.resetTestingModule());

  // ── categoryRows ──────────────────────────────────────────────────────────

  describe('categoryRows()', () => {
    it('returns empty array when boardState is null', () => {
      const storeMock = makeStoreMock();
      storeMock.boardState.set(null as never);
      const { component } = buildComponent(storeMock);

      expect(component.categoryRows()).toEqual([]);
    });

    it('returns one row per category', () => {
      const { component } = buildComponent();
      const rows = component.categoryRows();

      expect(rows).toHaveLength(2);
      expect(rows[0].key).toBe('HISTORY');
      expect(rows[1].key).toBe('PLAYER_ID');
    });

    it('each row contains the cells for that category', () => {
      const { component } = buildComponent();
      const rows = component.categoryRows();

      expect(rows[0].cells).toHaveLength(2);
      expect(rows[1].cells).toHaveLength(1);
    });

    it('uses the translated label from LanguageService', () => {
      const { component } = buildComponent();
      const rows = component.categoryRows();
      expect(rows[0].label).toBe('HISTORY');
    });
  });

  // ── isActivePlayer ────────────────────────────────────────────────────────

  describe('isActivePlayer()', () => {
    it('returns true for currentPlayerIndex (0)', () => {
      const { component } = buildComponent();
      expect(component.isActivePlayer(0)).toBe(true);
    });

    it('returns false for the other player (1)', () => {
      const { component } = buildComponent();
      expect(component.isActivePlayer(1)).toBe(false);
    });

    it('returns false when boardState is null', () => {
      const storeMock = makeStoreMock();
      storeMock.boardState.set(null as never);
      const { component } = buildComponent(storeMock);
      expect(component.isActivePlayer(0)).toBe(false);
    });
  });

  // ── scoreCardClass ────────────────────────────────────────────────────────

  describe('scoreCardClass()', () => {
    it('returns "active" for the current player index', () => {
      const { component } = buildComponent();
      expect(component.scoreCardClass(0)).toBe('active');
    });

    it('returns empty string for the non-current player', () => {
      const { component } = buildComponent();
      expect(component.scoreCardClass(1)).toBe('');
    });
  });

  // ── double-down arming ────────────────────────────────────────────────────

  describe('armDouble()', () => {
    it('calls store.armDouble', () => {
      const { component, storeMock } = buildComponent();

      component.armDouble();

      expect(storeMock.armDouble).toHaveBeenCalled();
    });
  });

  describe('disarmDouble()', () => {
    it('calls store.disarmDouble', () => {
      const { component, storeMock } = buildComponent();

      component.disarmDouble();

      expect(storeMock.disarmDouble).toHaveBeenCalled();
    });
  });

  // ── selectQuestion ────────────────────────────────────────────────────────

  describe('selectQuestion()', () => {
    it('does NOT call store.selectQuestion for an already-answered cell', async () => {
      const { component, storeMock } = buildComponent();

      await component.selectQuestion({ answered: true, question_id: 'q2' });

      expect(storeMock.selectQuestion).not.toHaveBeenCalled();
    });

    it('does NOT call store.selectQuestion when question_id is missing', async () => {
      const { component, storeMock } = buildComponent();

      await component.selectQuestion({ answered: false, question_id: null });

      expect(storeMock.selectQuestion).not.toHaveBeenCalled();
    });

    it('calls store.selectQuestion for an unanswered cell with a question_id', async () => {
      const { component, storeMock } = buildComponent();

      await component.selectQuestion({ answered: false, question_id: 'q1' });

      expect(storeMock.selectQuestion).toHaveBeenCalledWith('q1');
    });
  });

  // ── isLocalPlayer / canPickCells ─────────────────────────────────────────

  describe('isLocalPlayer() and canPickCells()', () => {
    it('isLocalPlayer delegates to store.isLocalPlayer', () => {
      const storeMock = makeStoreMock();
      storeMock.isLocalPlayer.mockReturnValue(false);
      const { component } = buildComponent(storeMock);

      expect(component.isLocalPlayer(1)).toBe(false);
      expect(storeMock.isLocalPlayer).toHaveBeenCalledWith(1);
    });

    it('canPickCells returns true when isLocalPlayer is true for the current index', () => {
      const { component } = buildComponent();
      expect(component.canPickCells()).toBe(true);
    });
  });
});
