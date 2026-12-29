import dynamic from 'next/dynamic';
import { getServerSideCredentialsPropsWithOptions } from '../../lib/getServerSideCredentialsProps';

const Inspector = dynamic(
  () => import('../../components/Inspector/Inspector'),
  { ssr: false },
);

export default function DeviceTestPage() {
  return <Inspector autoJoinDemoCall />;
}

export const getServerSideProps = getServerSideCredentialsPropsWithOptions({
  signInAutomatically: true,
});
