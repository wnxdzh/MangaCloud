import React, { useEffect, useState } from 'react';
import { getSyncImageUrl, resolveImageUrlAsync } from '../services/api';

type CloudImageProps = Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'src'> & {
  rawSrc?: string;
};

/**
 * Renders both standard URLs (web / static assets) and `mcimg://` virtual URIs
 * (on-device CapacitorHttp -> RAM-cached blob URLs with zero phone disk writes).
 */
export const CloudImage: React.FC<CloudImageProps> = ({ rawSrc = '', onError, ...rest }) => {
  const [resolved, setResolved] = useState<string>(() => getSyncImageUrl(rawSrc) ?? '');

  useEffect(() => {
    if (!rawSrc) {
      setResolved('');
      return;
    }

    const syncHit = getSyncImageUrl(rawSrc);
    if (syncHit !== null) {
      setResolved(syncHit);
      return;
    }

    setResolved('');
    let cancelled = false;
    resolveImageUrlAsync(rawSrc)
      .then((url) => {
        if (!cancelled) setResolved(url);
      })
      .catch((err) => {
        if (!cancelled && onError) {
          onError(err as unknown as React.SyntheticEvent<HTMLImageElement, Event>);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [rawSrc]);

  if (!resolved) {
    return <div className={rest.className} aria-hidden={rest['aria-hidden']} />;
  }

  return <img {...rest} src={resolved} onError={onError} />;
};
