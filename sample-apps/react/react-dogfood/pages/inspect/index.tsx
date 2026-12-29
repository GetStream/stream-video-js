import dynamic from 'next/dynamic';
import { getServerSideCredentialsPropsWithOptions } from '../../lib/getServerSideCredentialsProps';

const Inspector = dynamic(
  () => import('../../components/Inspector/Inspector'),
  { ssr: false },
);

export default Inspector;

export const getServerSideProps = getServerSideCredentialsPropsWithOptions({
  signInAutomatically: true,
});
