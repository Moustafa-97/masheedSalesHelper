import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { checkProductionConfig, configureApp } from './setup.js';

async function bootstrap() {
  checkProductionConfig();
  const app = configureApp(await NestFactory.create(AppModule));
  await app.listen(process.env.PORT ?? 4000);
}
await bootstrap();
