import { Outlet } from 'react-router';
import { VideoClientProvider } from '../VideoClientProvider';

export const Hosts = () => {
  return (
    <VideoClientProvider>
      <Outlet />
    </VideoClientProvider>
  );
};
