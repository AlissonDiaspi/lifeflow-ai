import { Test, TestingModule } from '@nestjs/testing';
import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as argon2 from 'argon2';

import { AuthService } from './auth.service';
import { UsersService } from '../users/users.service';
import { PrismaService } from '../prisma/prisma.service';

describe('AuthService', () => {
  let service: AuthService;

  const user = {
    id: 'user-123',
    name: 'Usuario Teste',
    email: 'teste@lifeflow.local',
    passwordHash: '',
    isActive: true,
  };

  const usersServiceMock = {
    findByEmail: jest.fn(),
    create: jest.fn(),
  };

  const prismaServiceMock = {
    $transaction: jest.fn(),
    $queryRaw: jest.fn(),
    user: { findFirst: jest.fn() },
    session: {
      findMany: jest.fn(),
      create: jest.fn(),
      findUnique: jest.fn(),
      updateMany: jest.fn(),
    },
  };

  const jwtServiceMock = {
    signAsync: jest.fn(),
  };

  const configServiceMock = {
    get: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    prismaServiceMock.$transaction.mockImplementation(
      (work: (tx: unknown) => unknown) => work(prismaServiceMock),
    );
    prismaServiceMock.$queryRaw.mockResolvedValue([{ id: user.id }]);
    prismaServiceMock.user.findFirst.mockResolvedValue({ id: user.id });
    prismaServiceMock.session.findMany.mockResolvedValue([]);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: UsersService, useValue: usersServiceMock },
        { provide: PrismaService, useValue: prismaServiceMock },
        { provide: JwtService, useValue: jwtServiceMock },
        { provide: ConfigService, useValue: configServiceMock },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);

    user.passwordHash = await argon2.hash('SenhaSegura12345');

    configServiceMock.get.mockReturnValue('7');
    jwtServiceMock.signAsync.mockResolvedValue('access-token');
  });

  it('should register a user with a hashed password', async () => {
    usersServiceMock.create.mockImplementation(
      (data: { name: string; email: string }) =>
        Promise.resolve({
          id: 'user-123',
          name: data.name,
          email: data.email,
        }),
    );

    const result = await service.register({
      name: 'Usuario Teste',
      email: 'TESTE@LIFEFLOW.LOCAL',
      password: 'SenhaSegura12345',
    });

    expect(result.email).toBe('teste@lifeflow.local');

    const createData = (
      usersServiceMock.create.mock.calls as [{ passwordHash: string }][]
    )[0][0];

    expect(createData.passwordHash).not.toBe('SenhaSegura12345');

    expect(
      await argon2.verify(createData.passwordHash, 'SenhaSegura12345'),
    ).toBe(true);
  });

  it('should login with valid credentials', async () => {
    usersServiceMock.findByEmail.mockResolvedValue(user);

    prismaServiceMock.session.create.mockResolvedValue({
      id: 'session-123',
      userId: user.id,
    });

    const result = await service.login({
      email: user.email,
      password: 'SenhaSegura12345',
    });

    expect(result.accessToken).toBe('access-token');
    expect(result.refreshToken).toBeDefined();
    expect(result.tokenType).toBe('Bearer');
    expect(result.user.email).toBe(user.email);
  });

  it('should reject invalid passwords', async () => {
    usersServiceMock.findByEmail.mockResolvedValue(user);

    await expect(
      service.login({
        email: user.email,
        password: 'SenhaIncorreta',
      }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('should reject nonexistent users', async () => {
    usersServiceMock.findByEmail.mockResolvedValue(null);

    await expect(
      service.login({
        email: 'naoexiste@lifeflow.local',
        password: 'SenhaSegura12345',
      }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('should rotate refresh tokens', async () => {
    prismaServiceMock.session.findUnique.mockResolvedValue({
      id: 'session-123',
      userId: user.id,
      revokedAt: null,
      expiresAt: new Date(Date.now() + 86400000),
      user,
    });

    prismaServiceMock.session.updateMany.mockResolvedValue({
      count: 1,
    });

    const result = await service.refresh('old-refresh-token');

    expect(result.accessToken).toBe('access-token');
    expect(result.refreshToken).not.toBe('old-refresh-token');

    expect(prismaServiceMock.session.updateMany).toHaveBeenCalled();
  });

  it('should reject expired sessions', async () => {
    prismaServiceMock.session.findUnique.mockResolvedValue({
      id: 'session-123',
      userId: user.id,
      revokedAt: null,
      expiresAt: new Date(Date.now() - 86400000),
      user,
    });

    await expect(service.refresh('expired-refresh-token')).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('should reject reused refresh tokens', async () => {
    prismaServiceMock.session.findUnique.mockResolvedValue({
      id: 'session-123',
      userId: user.id,
      revokedAt: null,
      expiresAt: new Date(Date.now() + 86400000),
      user,
    });

    prismaServiceMock.session.updateMany.mockResolvedValue({
      count: 0,
    });

    await expect(service.refresh('already-used-token')).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('should revoke a session on logout', async () => {
    prismaServiceMock.session.updateMany.mockResolvedValue({
      count: 1,
    });

    const result = await service.logout('refresh-token');

    expect(result.message).toBe('Logged out successfully');

    expect(prismaServiceMock.session.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          revokedAt: expect.any(Date) as unknown,
        },
      }),
    );
  });
});
