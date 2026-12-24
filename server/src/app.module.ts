import { Module } from "@nestjs/common";
import { GemmaController } from "./gemma.controller";
import { GemmaService } from "./gemma.service";
import { HealthController } from "./health.controller";
import { TtsController } from "./tts.controller";
import { TtsService } from "./tts.service";

@Module({
  controllers: [GemmaController, TtsController, HealthController],
  providers: [GemmaService, TtsService],
})
export class AppModule {}
