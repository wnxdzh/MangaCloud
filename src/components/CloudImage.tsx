import React, { useEffect, useState } from 'react';
import { resolveImageUrl, resolveImageUrlAsync } from '../services/api';

interface CloudImageProps extends Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'src'> {
  src: string;
}

/**
 * Seamless dual-runtime image component:
 * - Web / Preview mode: renders direct authenticated `/api/proxy/image` URLs with zero overhead.
 * - Native Phone (.ipa / .apk) mode: resolves `native-img://` URIs via CapacitorHttp LRU Blob cache.
 */
export const CloudImage: React.FC<CloudImageProps> = ({ src, onError, ...rest }) => {
  const [resolved, setResolved] = useState<string>(() => resolveImageUrl(src));

  useEffect(() => {
    if (!src) {
      setResolved('');
      return;
    }
    if (!src.startsWith('native-img://')) {
      setResolved(resolveImageUrl(src));
      return;
    }
    const syncHit = resolveImageUrl(src);
    if (syncHit) {
      setResolved(syncHit);
      return;
    }
    let active = true;
    resolveImageUrlAsync(src)
      .then((blobUrl) => {
        if (active) setResolved(blobUrl);
      })
      .catch(() => {
        if (active && onError) {
          onError({} as React.SyntheticEvent<HTMLImageElement, Event>);
        }
      });
    return () => {
      active = false;
    };
  }, [src, onError]);

  if (!resolved) {
    return null;
  }

  return <img src={resolved} referrerPolicy="no-referrer" onError={onError} {...rest} />;
};
