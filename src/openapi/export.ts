const { NestFactory } = require('@nestjs/core');
const { AppModule } = require('../app.module');
const { DocumentBuilder, SwaggerModule } = require('@nestjs/swagger');
const fs = require('node:fs');

async function exportOpenApi(): Promise<void> {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });

  const config = new DocumentBuilder()
    .setTitle('HireSphere Backend API')
    .setDescription('API dokumentasi untuk hiresphere-backend')
    .setVersion('1.0.0')
    .build();

  const document = SwaggerModule.createDocument(app, config);
  const outPath = 'openapi/swagger.json';
  fs.mkdirSync('openapi', { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(document, null, 2), 'utf8');

  console.log(`openapi:export ditulis ke ${outPath}`);
  await app.close();
}

exportOpenApi().catch((err) => {
  console.error(
    `openapi:export gagal: ${
      err instanceof Error ? err.message : String(err)
    }`,
  );
  process.exit(1);
});
