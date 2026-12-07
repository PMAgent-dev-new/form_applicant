// Next.js のルートには標準のエクスポートだけを置く。検査ヘルパーは handler.ts に分離。
export { GET } from './handler';
export const dynamic = 'force-dynamic';
export const maxDuration = 25;
