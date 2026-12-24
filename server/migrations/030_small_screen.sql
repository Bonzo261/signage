-- Klein scherm (zoals een Lenovo Smart Clock): dia's met grotere letters in kleine clips.
ALTER TABLE presentations DROP CONSTRAINT presentations_orientation_check;
ALTER TABLE presentations ADD CONSTRAINT presentations_orientation_check
  CHECK (orientation IN ('liggend', 'staand-rechtsom', 'staand-linksom', 'klein'));
