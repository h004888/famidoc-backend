import '../src/core/config/load-environment';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from '../src/app.module';
import { transformOpenApiWithEnvelope } from '../src/core/swagger/swagger-envelope.transformer';

async function exportOpenApi() {
  const app = await NestFactory.create(AppModule, { logger: false });
  try {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('FamiDoc Healthcare Backend API')
      .setDescription(
        'Tài liệu chuẩn OpenAPI / Swagger UI chính thức của hệ thống Bác sĩ Gia đình FamiDoc',
      )
      .setVersion('1.0.0')
      .addBearerAuth(
        {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          name: 'Authorization',
          description: 'Nhập JWT Bearer token vào đây',
          in: 'header',
        },
        'JWT-auth',
      )
      .build();

    const document = transformOpenApiWithEnvelope(
      SwaggerModule.createDocument(app, swaggerConfig),
    );

    const outputPath = join(process.cwd(), 'openapi.json');
    writeFileSync(outputPath, JSON.stringify(document, null, 2), 'utf-8');
    console.log(`[export-openapi] Đã xuất thành công: ${outputPath}`);
  } finally {
    await app.close();
  }
}

void exportOpenApi();
