import { StreamClient } from '@stream-io/node-sdk';
import type { NextApiRequest, NextApiResponse } from 'next';
import { meetingId } from '../../../lib/idGenerators';
import { hasValidBearer } from '../../../lib/sharedSecret';

const maxNameLength = 255;

const toCallName = (name: unknown) =>
  (typeof name === 'string' && name.trim().slice(0, maxNameLength)) ||
  'Pronto Call';

const upsertCallFromGcal = async (
  req: NextApiRequest,
  res: NextApiResponse,
) => {
  if (!hasValidBearer(req.headers.authorization, process.env.GCAL_API_SECRET)) {
    res.status(401).send('Unauthorized');
    return;
  }

  if (req.method !== 'POST' && req.method !== 'PATCH') {
    res.setHeader('Allow', 'POST, PATCH');
    res.status(405).send('Method not allowed');
    return;
  }

  const callId = req.method === 'PATCH' ? req.query.callId?.[0] : meetingId();
  const name = toCallName(req.body?.name);

  if (!callId) {
    res.status(400).send('Missing call id');
    return;
  }

  const client = new StreamClient(
    process.env.STREAM_API_KEY!,
    process.env.STREAM_SECRET_KEY!,
  );

  const call = client.video.call('default', callId);

  if (req.method === 'PATCH') {
    await call.update({
      custom: { name },
    });
  } else {
    await call.create({
      data: {
        custom: { name },
        created_by: {
          id: 'pronto-gcal',
          name: 'Pronto Calendar Integration',
          role: 'user',
        },
      },
    });
  }

  return res.status(200).send(callId);
};

export default upsertCallFromGcal;
