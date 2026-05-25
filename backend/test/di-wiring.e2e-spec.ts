// DI-wiring smoke test — compiles the real AppModule with zero mocks and
// asserts that every guard referenced via @UseGuards() on any controller
// method or class resolves from the real DI container.
//
// WHY: PR #235 fixed a Railway outage where GameModule omitted AuthModule.
// Unit tests passed because they overrode AuthGuard, but the app failed to
// bootstrap in production for 10 consecutive deploys. This test catches
// that entire regression class: if a guard's owning module is not imported,
// app.get(GuardClass, { strict: false }) throws and the spec fails.

import 'reflect-metadata';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, Type } from '@nestjs/common';
import { DiscoveryModule, DiscoveryService } from '@nestjs/core';
import { AppModule } from '../src/app.module';

// Keys NestJS uses to attach guard metadata at the handler level.
const GUARDS_METADATA = '__guards__';

/**
 * Collect all guard classes declared on a target (class or method prototype).
 * @UseGuards(SomeClass) stores the class constructor directly.
 * @UseGuards(new SomeInstance()) stores an already-constructed object — those
 * are self-contained and cannot be verified via app.get(); skip them.
 */
function extractGuardClasses(target: object): Array<Type<unknown>> {
  const raw: unknown[] = Reflect.getMetadata(GUARDS_METADATA, target) ?? [];

  return raw.filter((g): g is Type<unknown> => typeof g === 'function');
}

describe('DI Wiring Smoke Test', () => {
  let app: INestApplication;
  let discoveryService: DiscoveryService;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule, DiscoveryModule],
    }).compile();

    // Do NOT call app.init() — we only need the DI container, not HTTP
    // listeners or lifecycle hooks that talk to real infrastructure.
    app = moduleFixture.createNestApplication();

    discoveryService = moduleFixture.get(DiscoveryService);
  });

  afterAll(async () => {
    await app.close();
  });

  it('compiles AppModule with zero mocked providers', () => {
    // If beforeAll did not throw, the module graph is consistent.
    expect(app).toBeDefined();
    expect(discoveryService).toBeDefined();
  });

  it('every @UseGuards() guard on every controller method resolves from DI', () => {
    const controllers = discoveryService.getControllers();

    expect(controllers.length).toBeGreaterThan(0);

    const failures: string[] = [];

    for (const wrapper of controllers) {
      const { instance, metatype } = wrapper;

      if (!instance || !metatype) continue;

      const controllerName = metatype.name;

      // --- Class-level guards ---
      for (const guardClass of extractGuardClasses(metatype)) {
        try {
          app.get(guardClass, { strict: false });
        } catch {
          failures.push(
            `${controllerName} [class-level]: guard ${guardClass.name} not resolvable from DI`,
          );
        }
      }

      // --- Method-level guards ---
      const prototype = Object.getPrototypeOf(instance) as Record<
        string,
        unknown
      >;

      for (const methodName of Object.getOwnPropertyNames(prototype)) {
        if (methodName === 'constructor') continue;

        const handler = prototype[methodName];
        if (typeof handler !== 'function') continue;

        for (const guardClass of extractGuardClasses(handler)) {
          try {
            app.get(guardClass, { strict: false });
          } catch {
            failures.push(
              `${controllerName}#${methodName}: guard ${guardClass.name} not resolvable from DI`,
            );
          }
        }
      }
    }

    if (failures.length > 0) {
      // Print all failures at once so a single test run reveals every broken
      // wiring problem rather than stopping at the first one.
      const report = [
        `${failures.length} guard(s) could not be resolved from the DI container:`,
        ...failures.map((f) => `  • ${f}`),
      ].join('\n');

      fail(report);
    }
  });
});
