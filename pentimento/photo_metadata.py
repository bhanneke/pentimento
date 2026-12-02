"""Optional camera/date EXIF, with a small allowlist and no location or identifiers."""
from PIL import Image

# Copy values, never source IFD offsets, thumbnails, MakerNotes or arbitrary text.
CAMERA_TAGS = {271, 272, 306}  # Make, Model, DateTime
EXPOSURE_TAGS = {
    33434, 33437, 34850, 34855,  # ExposureTime, FNumber, ExposureProgram, ISO
    36867, 36868, 36880, 36881, 36882,  # Dates and UTC offsets
    37377, 37378, 37380, 37383, 37384, 37385, 37386,
    37520, 37521, 37522,  # Subsecond capture times
    41986, 41987, 41989, 42035, 42036,  # ExposureMode, WB, focal length, lens make/model
}
EXIF_IFD = 34665


def camera_and_date_exif(image):
    """Rebuild EXIF after orientation has been applied to the image pixels."""
    try:
        source = image.getexif()
        output = Image.Exif()
        for tag in CAMERA_TAGS:
            if tag in source:
                output[tag] = source[tag]
        detail = source.get_ifd(EXIF_IFD) if EXIF_IFD in source else {}
        kept = {tag: value for tag, value in detail.items() if tag in EXPOSURE_TAGS}
        if kept:
            output[EXIF_IFD] = kept
        return output.tobytes() if output else b''
    except (ValueError, TypeError, KeyError, OSError, OverflowError) as exc:
        raise ValueError('Photo metadata could not be preserved. Turn off camera/date metadata and try again.') from exc
