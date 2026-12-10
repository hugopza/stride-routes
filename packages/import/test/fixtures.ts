// Fictional samples laid out near the west side of Madrid's public Retiro Park.
export const segmentedGpx = `<?xml version="1.0"?>
<gpx xmlns="http://www.topografix.com/GPX/1/1" xmlns:gar="http://www.garmin.com/xmlschemas/TrackPointExtension/v1" version="1.1" creator="Synthetic fixture">
  <trk><type>Running</type>
    <trkseg>
      <trkpt lat="40.413" lon="-3.684"><ele>100</ele><time>2026-04-04T08:00:00Z</time>
        <extensions><gar:TrackPointExtension><gar:hr>140</gar:hr><gar:cad>80</gar:cad></gar:TrackPointExtension></extensions>
      </trkpt>
      <trkpt lat="40.416" lon="-3.684"><ele>150</ele><time>2026-04-04T08:02:00Z</time>
        <extensions><gar:TrackPointExtension><gar:hr>150</gar:hr><gar:cad>84</gar:cad></gar:TrackPointExtension></extensions>
      </trkpt>
      <trkpt lat="40.416" lon="-3.684"><ele>106</ele><time>2026-04-04T08:03:00Z</time></trkpt>
      <trkpt lat="40.413" lon="-3.684"><ele>108</ele><time>2026-04-04T08:05:00Z</time>
        <extensions><gar:TrackPointExtension><gar:hr>160</gar:hr></gar:TrackPointExtension></extensions>
      </trkpt>
    </trkseg>
    <trkseg>
      <trkpt lat="40.416" lon="-3.684"><ele>205</ele><time>2026-04-04T08:07:00Z</time></trkpt>
      <trkpt lat="40.413" lon="-3.684"><ele>204</ele><time>2026-04-04T08:09:00Z</time></trkpt>
      <trkpt lat="40.416" lon="-3.684"><ele>205</ele><time>2026-04-04T08:11:00Z</time></trkpt>
    </trkseg>
  </trk>
</gpx>`;

export const dstGpx = `<g:gpx xmlns:g="http://www.topografix.com/GPX/1/1" version="1.1" creator="Synthetic">
  <g:trk><g:trkseg>
    <g:trkpt lat="40.413" lon="-3.684"><g:time>2026-10-25T02:50:00+02:00</g:time></g:trkpt>
    <g:trkpt lat="40.416" lon="-3.684"><g:time>2026-10-25T02:00:00+01:00</g:time></g:trkpt>
  </g:trkseg></g:trk>
</g:gpx>`;

export const activityTcx = `<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">
  <Activities><Activity Sport="Running">
    <Id>2026-04-04T08:00:00Z</Id>
    <Lap StartTime="2026-04-04T08:00:00Z">
      <TotalTimeSeconds>100</TotalTimeSeconds><DistanceMeters>330</DistanceMeters><Calories>200</Calories>
      <AverageHeartRateBpm><Value>145</Value></AverageHeartRateBpm>
      <Track>
        <Trackpoint><Time>2026-04-04T08:00:00Z</Time><Position><LatitudeDegrees>40.413</LatitudeDegrees><LongitudeDegrees>-3.684</LongitudeDegrees></Position>
          <AltitudeMeters>100</AltitudeMeters><HeartRateBpm><Value>130</Value></HeartRateBpm></Trackpoint>
        <Trackpoint><Time>2026-04-04T08:02:00Z</Time><Position><LatitudeDegrees>40.416</LatitudeDegrees><LongitudeDegrees>-3.684</LongitudeDegrees></Position>
          <AltitudeMeters>108</AltitudeMeters><HeartRateBpm><Value>159</Value></HeartRateBpm></Trackpoint>
      </Track>
    </Lap>
    <Lap StartTime="2026-04-04T08:03:00Z">
      <Track>
        <Trackpoint><Time>2026-04-04T08:03:00Z</Time><DistanceMeters>330</DistanceMeters><HeartRateBpm><Value>150</Value></HeartRateBpm></Trackpoint>
        <Trackpoint><Time>2026-04-04T08:03:30Z</Time><DistanceMeters>385</DistanceMeters><HeartRateBpm><Value>170</Value></HeartRateBpm></Trackpoint>
      </Track>
    </Lap>
  </Activity></Activities>
</TrainingCenterDatabase>`;

export const manualCsv = [
  '\uFEFFdate;distance_km;duration;avg_hr;rpe;notes',
  '2026-03-29;5,25;26:30;152;6-7;"Volta al parc; ritme ""suau"""',
  '2026-03-29T02:10:00;3,2;19:00;;;', // Local time skipped by spring DST.
  '2026-02-30;-2;12:95;0;8-5;',
  '2026-03-30;10,2;1:02:03;;6,5;"Primera línia',
  'segona línia"',
  '2026-10-25T02:10:00;3;20:00;;;', // Local time repeated by fall DST.
  '2026-10-25T02:10:00+01:00;3;20:00;;;',
].join('\r\n');
