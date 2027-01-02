import React from "react";
import {
  ListItem,
  ListItemButton,
  ListItemText,
  ListItemAvatar,
  Avatar,
  Grid,
} from "@mui/material";

import { User } from "../models";

export interface UserListItemProps {
  user: User;
  setReceiver: Function;
  index: Number;
}

const UserListItem: React.FC<UserListItemProps> = ({ user, setReceiver, index }) => {
  const fullName = `${user.firstName} ${user.lastName}`;

  const handleSelect = () => {
    setReceiver(user);
  };

  return (
    <ListItem data-test={`user-list-item-${user.id}`} disablePadding>
      <ListItemButton
        component="button"
        type="button"
        onClick={handleSelect}
        aria-label={`Select ${fullName} as recipient`}
      >
        <ListItemAvatar>
          <Avatar src={user.avatar} />
        </ListItemAvatar>
        <ListItemText
          primary={fullName}
          secondary={
            <span>
              <Grid
                component={"span"}
                container
                direction="row"
                justifyContent="flex-start"
                alignItems="flex-start"
                spacing={1}
              >
                <Grid item component={"span"}>
                  <b>U: </b>
                  {user.username}
                </Grid>
                <Grid item component={"span"}>
                  &bull;
                </Grid>
                <Grid item component={"span"}>
                  <b>E: </b>
                  {user.email}
                </Grid>
                <Grid item component={"span"}>
                  &bull;
                </Grid>
                <Grid item component={"span"}>
                  <b>P: </b>
                  {user.phoneNumber}
                </Grid>
              </Grid>
            </span>
          }
        />
      </ListItemButton>
    </ListItem>
  );
};

export default UserListItem;
