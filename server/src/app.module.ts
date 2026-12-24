import { Module } from "@nestjs/common";
import { GemmaController } from "./gemma.controller";
import { GemmaService } from "./gemma.service";
import { HealthController } from "./health.controller";

@Module({
  controllers: [GemmaController, HealthController],
  providers: [GemmaService],
})
export class AppModule {}
