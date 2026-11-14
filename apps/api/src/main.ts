import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import 'dotenv/config';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  app.setGlobalPrefix('api');

  await app.listen(
    process.env.PORT ?? 3001,
    '127.0.0.1',
  );

  console.log(
    'LifeFlow AI API running on http://localhost:3001/api',
  );
}

bootstrap();