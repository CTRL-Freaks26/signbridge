import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module";
import { configure } from "./setup";

async function bootstrap() {
  const app = configure(await NestFactory.create<NestExpressApplication>(AppModule));
  app.enableShutdownHooks();
  await app.listen(Number(process.env.PORT) || 3000, "0.0.0.0");
}

void bootstrap();
