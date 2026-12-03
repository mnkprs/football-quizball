import { BadRequestException, ConflictException } from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import { AllExceptionsFilter } from './all-exceptions.filter';

function run(exception: unknown) {
  const json = jest.fn();
  const res = { status: jest.fn(() => ({ json })) };
  const host = {
    switchToHttp: () => ({
      getResponse: () => res,
      getRequest: () => ({ method: 'POST', url: '/x' }),
    }),
  } as unknown as ArgumentsHost;
  new AllExceptionsFilter().catch(exception, host);
  return { status: res.status.mock.calls[0][0], body: json.mock.calls[0][0] };
}

describe('AllExceptionsFilter', () => {
  it('keeps the error code and extra fields of an object body', () => {
    const { status, body } = run(
      new ConflictException({ error: 'insufficient_points', available: 10, required: 30 }),
    );
    expect(status).toBe(409);
    expect(body).toMatchObject({
      statusCode: 409,
      error: 'insufficient_points',
      available: 10,
      required: 30,
    });
  });

  it('keeps the message of a string exception', () => {
    const { body } = run(new BadRequestException('bad session_id'));
    expect(body).toMatchObject({ statusCode: 400, message: 'bad session_id' });
  });

  it('hides internals of a non-HTTP error', () => {
    const { status, body } = run(new Error('db password leaked'));
    expect(status).toBe(500);
    expect(body).toEqual({
      statusCode: 500,
      message: 'Internal server error',
      timestamp: expect.any(String),
    });
  });
});
