import type { Metadata } from 'next';

// `export { default } from` は default しか運ばない（名前付き export の metadata は
// 再エクスポートされない）ため、画面はルートと同一でも metadata はここに書く必要がある。
export const metadata: Metadata = {
  title: 'タクシー運転手の転職ならライドジョブ｜応募フォーム',
  // 指定しないと layout のメディア向けの説明が出るので、求人の紹介の説明を持つ（/ と /taxi は同じ文言）
  description:
    '未経験でタクシー会社に就職するならライドジョブ。お住まいの地域のタクシー求人から、あなたに合うおすすめ求人をご紹介します。',
};

export { default } from '../page';
