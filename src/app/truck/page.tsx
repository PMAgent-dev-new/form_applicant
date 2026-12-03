import type { Metadata } from 'next';
import ApplicationForm from '../components/ApplicationForm';

export const metadata: Metadata = {
  title: 'トラックドライバーの転職ならライドジョブ｜応募フォーム',
  description:
    '未経験からトラックドライバーへ。ライドジョブは、お住まいの地域のトラックドライバー求人から、あなたに合うおすすめ求人をご紹介します。',
};

export default function TruckPage() {
  return <ApplicationForm preset="truck" peopleImageSrc="/images/kange2.webp" variant="A" showPeopleImage={false} />;
}
