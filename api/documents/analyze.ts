import { processDocumentAnalysis } from '../../server/advancedAi';

interface ServerlessReq {
  method?: string;
  body?: unknown;
}

interface ServerlessRes {
  status: (code: number) => ServerlessRes;
  json: (body: unknown) => void;
}

export default async function handler(req: ServerlessReq, res: ServerlessRes) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  try {
    const result = await processDocumentAnalysis(req.body);
    res.status(200).json(result);
  } catch (err: unknown) {
    console.error('Vercel document analysis error:', err);
    const statusCode =
      err && typeof err === 'object' && 'statusCode' in err
        ? Number((err as { statusCode: number }).statusCode)
        : 500;
    const message =
      err instanceof Error ? err.message : 'حدث خطأ أثناء تحليل الملف المرفق.';
    res.status(statusCode).json({ error: message });
  }
}
