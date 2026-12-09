import React, { useEffect, useRef, useState } from 'react';
import { Camera, X } from 'lucide-react';
import { fileToOptimizedDataUrl, handleProductImageError, resolveDriveImageUrl } from '../../imageUtils';

/** "Betadine Ointment 20gm" -> BO, "Metformin" -> ME, like the letters of a profile without a photo. */
export function productInitials(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter((w) => /^\p{L}/u.test(w));
  if (words.length === 0) return name.trim().slice(0, 2).toUpperCase() || '?';
  return (words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words[1][0]).toUpperCase();
}

interface Props {
  name: string;
  imageUrl: string | null;
  /** Makes the picture editable: hover (or focus) shows Upload, and the X removes it. */
  onChange?: (imageUrl: string | null) => Promise<void>;
  onError?: (message: string) => void;
}

/** Product picture, or the initials of the product when it has none (or it cannot be loaded). */
export const ProductImage: React.FC<Props> = ({ name, imageUrl, onChange, onError }) => {
  const [broken, setBroken] = useState(false);
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => setBroken(false), [imageUrl]);

  const picture = imageUrl && !broken ? (
    <img
      src={resolveDriveImageUrl(imageUrl)}
      alt=""
      loading="lazy"
      onError={(e) => {
        handleProductImageError(e, imageUrl); // tries the other Google Drive addresses first
        if (e.currentTarget.src.startsWith('data:image/svg')) setBroken(true);
      }}
    />
  ) : <span className="vs-initials" aria-hidden="true">{productInitials(name)}</span>;

  if (!onChange) return <span className="vs-thumb">{picture}</span>;

  const save = async (next: () => Promise<string | null>) => {
    setSaving(true);
    try {
      await onChange(await next());
    } catch (err: any) {
      onError?.(err?.message || 'The image could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <span className={`vs-thumb vs-thumb-edit ${saving ? 'saving' : ''}`}>
      {picture}
      <button type="button" className="vs-upload" disabled={saving} title={imageUrl ? 'Change image' : 'Upload image'} aria-label={`${imageUrl ? 'Change' : 'Upload'} image of ${name}`} onClick={() => fileRef.current?.click()}>
        <Camera size={20} aria-hidden="true" />
        <span>{saving ? 'Saving…' : imageUrl ? 'Change' : 'Upload'}</span>
      </button>
      {imageUrl && !saving && (
        <button type="button" className="vs-remove-image" title="Remove image" aria-label={`Remove image of ${name}`} onClick={() => save(async () => null)}><X size={13} /></button>
      )}
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        aria-label="Product image file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          // Kept small: the pictures of all products load together with the stock list.
          if (file) save(() => fileToOptimizedDataUrl(file, 320, 0.82));
        }}
      />
    </span>
  );
};
